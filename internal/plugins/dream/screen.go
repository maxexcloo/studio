package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"slices"
	"sync"

	"github.com/maxexcloo/studio/internal/store"
)

const maxScreened = 1024

// screenedCards remembers ready comparison card IDs already measured, pruned against each
// account's current ready set and bounded per account so it cannot grow without limit.
type screenedCards struct {
	mu        sync.Mutex
	byAccount map[int64]map[int64]struct{}
}

func (c *screenedCards) pruneAndFilter(account int64, ready []int64) []int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(ready) == 0 {
		delete(c.byAccount, account)
		return nil
	}
	seen := c.byAccount[account]
	if len(seen) == 0 {
		return ready
	}
	present := make(map[int64]struct{}, len(ready))
	var unscreened []int64
	for _, id := range ready {
		present[id] = struct{}{}
		if _, done := seen[id]; !done {
			unscreened = append(unscreened, id)
		}
	}
	for id := range seen {
		if _, ok := present[id]; !ok {
			delete(seen, id)
		}
	}
	if len(seen) == 0 {
		delete(c.byAccount, account)
	}
	return unscreened
}

func (c *screenedCards) mark(account, id int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.byAccount == nil {
		c.byAccount = map[int64]map[int64]struct{}{}
	}
	seen := c.byAccount[account]
	if seen == nil {
		seen = map[int64]struct{}{}
		c.byAccount[account] = seen
	}
	if len(seen) >= maxScreened {
		clear(seen)
	}
	seen[id] = struct{}{}
}

// A ready comparison whose sides all look more alike than screenPercentile of the account's latest
// screenHistory comparisons that showed a preference is passed as Too Similar before it is shown.
// With fewer than screenSamples of those, Dream screens nothing. Clips are never screened, as their
// vectors see only the start they share.
const (
	screenPercentile = .95
	screenHistory    = 200
	screenSamples    = 20
)

// screen passes ready comparisons whose sides look nearly the same. One waiting for a side's
// vector is shown as it is until the gallery embeds it.
func (s *service) screen(ctx context.Context, account int64) error {
	sides := map[int64][]int64{}
	var media []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id FROM dream_cards WHERE account_id=? AND source='comparison' AND kind='image' AND status='ready'`, account)
		if err != nil {
			return err
		}
		var ready []int64
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ready = append(ready, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		ids := s.screened.pruneAndFilter(account, ready)
		for _, id := range ids {
			if sides[id], err = resultIDs(ctx, tx, id, account); err != nil {
				return err
			}
			media = append(media, sides[id]...)
		}
		return nil
	})
	if err != nil || len(media) == 0 {
		return err
	}
	vectors, err := s.Store.VectorsOf(ctx, account, media)
	if err != nil {
		return err
	}
	threshold, measured := 0.0, false
	for id, members := range sides {
		alike, ok := likeness(members, vectors)
		if !ok {
			continue
		}
		if !measured {
			if threshold, err = s.screenThreshold(ctx, account); err != nil {
				return err
			}
			measured = true
		}
		if alike <= threshold {
			s.screened.mark(account, id)
			continue
		}
		held, err := s.setAside(ctx, account, id)
		if err != nil {
			return err
		}
		s.screened.mark(account, id)
		if held {
			slog.Info("Dream skipped a comparison as too similar", "account", account, "card", id, "likeness", alike, "threshold", threshold)
		}
	}
	return nil
}

// setAside passes a ready card as Too Similar on Dream's own account, which teaches nothing, and
// reports false when it was decided meanwhile.
func (s *service) setAside(ctx context.Context, account, id int64) (bool, error) {
	var outcome decision
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		if outcome, err = s.decide(ctx, tx, account, id, feedback{Action: "dislike", Reason: "similar"}); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE dream_cards SET decided_by='dream' WHERE id=?", id)
		return err
	})
	if errors.Is(err, errConflict) {
		return false, nil
	}
	if err == nil {
		s.decided(account, id, "dislike", outcome)
	}
	return err == nil, err
}

// screenThreshold is the likeness above which a comparison is too similar to show, or more than
// any likeness while there are too few samples.
func (s *service) screenThreshold(ctx context.Context, account int64) (float64, error) {
	var cards [][]int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT (SELECT json_group_array(m.media_id) FROM dream_members m WHERE m.card_id=c.id)
			FROM dream_cards c WHERE c.account_id=? AND c.source='comparison' AND c.kind='image' AND c.status='decided'
			AND (SELECT count(DISTINCT m.choice) FROM dream_members m WHERE m.card_id=c.id)>1
			ORDER BY c.decided_at DESC,c.id DESC LIMIT ?`, account, screenHistory)
		if err != nil {
			return err
		}
		cards, err = store.Collect(rows, func(rows *sql.Rows) ([]int64, error) {
			var raw []byte
			var ids []int64
			if err := rows.Scan(&raw); err != nil {
				return ids, err
			}
			if err := json.Unmarshal(raw, &ids); err != nil {
				return ids, err
			}
			return ids, nil
		})
		return err
	})
	if err != nil {
		return 0, err
	}
	vectors, err := s.Store.VectorsOf(ctx, account, slices.Concat(cards...))
	if err != nil {
		return 0, err
	}
	var samples []float64
	for _, ids := range cards {
		if alike, ok := likeness(ids, vectors); ok {
			samples = append(samples, alike)
		}
	}
	if len(samples) < screenSamples {
		slog.Info("Dream screens no comparisons yet", "account", account, "samples", len(samples), "needed", screenSamples)
		return math.Inf(1), nil
	}
	slices.Sort(samples)
	threshold := samples[int(math.Ceil(screenPercentile*float64(len(samples))))-1]
	slog.Info("Dream comparison screen", "account", account, "threshold", threshold, "percentile", screenPercentile,
		"samples", len(samples), "compared", len(cards))
	return threshold, nil
}

// likeness is how alike a comparison's least alike sides look, by cosine similarity of their unit
// vectors; ok is false until every side has one.
func likeness(ids []int64, vectors map[int64][]float32) (float64, bool) {
	least := math.Inf(1)
	for i, a := range ids {
		for _, b := range ids[i+1:] {
			x, y := vectors[a], vectors[b]
			if x == nil || y == nil || len(x) != len(y) {
				return 0, false
			}
			var dot float64
			for k := range x {
				dot += float64(x[k]) * float64(y[k])
			}
			least = min(least, dot)
		}
	}
	return least, len(ids) >= 2
}
