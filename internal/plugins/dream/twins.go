package dream

import (
	"context"
	"database/sql"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// twinHistory is how many of Dream's earlier new ideas, at most similarPause old, a new one's
// picture is compared with.
const twinHistory = 200

// newIdeas are the pictures of Dream's own new ideas, as c (card) and x (media), other than those
// Dream set aside. A project's, a steered idea, a series, a change and a comparison are meant to
// look like something, so none is held back or compared with.
const newIdeas = ` FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active
	JOIN media x ON x.job_id=d.job_id AND x.account_id=c.account_id AND x.deleted_at IS NULL
	WHERE c.account_id=?1 AND c.source IN ('explore','taste') AND c.project_id IS NULL AND c.kind='image' AND c.format='single' AND c.members=1
	AND c.decided_by='you'`

// holdTwins passes a new idea as Too Similar when its picture is nearly the same as one of Dream's
// latest: more alike than screenThreshold, the likeness past which the account's own comparisons,
// one prompt made two ways, hardly ever showed a preference. One the person brought back stays. That follows the embedding model in
// use, which a fixed likeness wouldn't. A picture waiting for its vector shows until it has one.
func (s *service) holdTwins(ctx context.Context, account int64) error {
	type idea struct{ card, media int64 }
	var ready []idea
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT c.id,x.id"+newIdeas+" AND c.status='ready' AND NOT c.kept ORDER BY x.id", account)
		if err != nil {
			return err
		}
		ready, err = store.Collect(rows, func(rows *sql.Rows) (i idea, err error) { return i, rows.Scan(&i.card, &i.media) })
		return err
	})
	if err != nil {
		return err
	}
	cards, media := make([]int64, len(ready)), map[int64]int64{}
	for i, r := range ready {
		cards[i], media[r.card] = r.card, r.media
	}
	unmeasured := s.unique.pruneAndFilter(account, cards)
	pictures := make([]int64, len(unmeasured))
	for i, card := range unmeasured {
		pictures[i] = media[card]
	}
	embedded, err := s.Store.VectorsOf(ctx, account, pictures)
	if err != nil || len(embedded) == 0 {
		return err
	}
	threshold, err := s.screenThreshold(ctx, account)
	if err != nil {
		return err
	}
	var maxOwn, minOwn int64
	for _, card := range unmeasured {
		own := media[card]
		if embedded[own] == nil {
			continue
		}
		if maxOwn == 0 || own > maxOwn {
			maxOwn = own
		}
		if minOwn == 0 || own < minOwn {
			minOwn = own
		}
	}
	if maxOwn == 0 {
		return nil
	}
	cutoff := time.Now().Add(-similarPause).UnixMilli()
	var history []int64
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT x.id"+newIdeas+" AND x.id<?2 AND c.created_at>=?3 ORDER BY x.id DESC",
			account, maxOwn, cutoff)
		if err != nil {
			return err
		}
		defer rows.Close()
		belowMin := 0
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			history = append(history, id)
			if id < minOwn {
				belowMin++
				if belowMin >= twinHistory {
					break
				}
			}
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	earlierByCard := make(map[int64][]int64, len(unmeasured))
	seenEarlier := map[int64]bool{}
	var allEarlier []int64
	for _, card := range unmeasured {
		own := media[card]
		if embedded[own] == nil {
			continue
		}
		i, _ := slices.BinarySearchFunc(history, own, func(id, target int64) int {
			if id >= target {
				return -1
			}
			return 1
		})
		earlier := history[i:min(i+twinHistory, len(history))]
		earlierByCard[card] = earlier
		for _, id := range earlier {
			if !seenEarlier[id] {
				seenEarlier[id] = true
				allEarlier = append(allEarlier, id)
			}
		}
	}
	allVectors := map[int64][]float32{}
	if len(allEarlier) > 0 {
		allVectors, err = s.Store.VectorsOf(ctx, account, allEarlier)
		if err != nil {
			return err
		}
	}
	for _, card := range unmeasured {
		own := media[card]
		if embedded[own] == nil {
			continue
		}
		earlier := earlierByCard[card]
		vectors := make(map[int64][]float32, len(earlier)+1)
		vectors[own] = embedded[own]
		for _, other := range earlier {
			if v, ok := allVectors[other]; ok {
				vectors[other] = v
			}
		}
		for _, other := range earlier {
			alike, ok := likeness([]int64{own, other}, vectors)
			if !ok || alike <= threshold {
				continue
			}
			held, err := s.setAside(ctx, account, card)
			if err != nil {
				return err
			}
			if held {
				slog.Info("Dream held back a near-twin", "account", account, "card", card, "like", other, "likeness", alike, "threshold", threshold)
			}
			break
		}
		// An earlier picture without its vector yet is measured against once it has one.
		if len(vectors) > len(earlier) {
			s.unique.mark(account, card)
		}
	}
	return nil
}
