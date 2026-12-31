package deck

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

func (s *Service) Deck(ctx context.Context, tx *sql.Tx, account int64) (wire.DeckCounts, error) {
	var counts wire.DeckCounts
	rows, err := tx.QueryContext(ctx, `SELECT kind,sum(status='ready' AND NOT apart),
		sum(status='generating' AND source!='comparison'),sum(status='failed'),sum(status='ready' AND apart)
		FROM (SELECT c.*,`+core.Apart+` AS apart FROM dream_cards c WHERE c.account_id=? AND c.status IN ('ready','pending','generating','failed'))
		GROUP BY kind`, account)
	if err != nil {
		return counts, err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var kind string
		var count wire.KindCount
		err = rows.Scan(&kind, &count.Ready, &count.Pending, &count.Failed, &count.Comparisons)
		if kind == "image" {
			counts.Image = count
		} else if kind == "video" {
			counts.Video = count
		}
		return none, err
	}); err != nil {
		return counts, err
	}
	for kind, count := range map[string]*wire.KindCount{"image": &counts.Image, "video": &counts.Video} {
		if count.Failed == 0 {
			continue
		}
		if err := tx.QueryRowContext(ctx, `SELECT error FROM dream_cards WHERE account_id=? AND kind=? AND status='failed'
			ORDER BY id DESC LIMIT 1`, account, kind).Scan(&count.Error); err != nil {
			return counts, err
		}
	}
	return counts, nil
}

// CardCounts counts the header's badges; the deck shows nothing while Dream is off.
func (s *Service) CardCounts(ctx context.Context, a accounts.Account, _ plugin.None) (wire.DeckCounts, error) {
	var out wire.DeckCounts
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		out, err = s.Deck(ctx, tx, a.ID)
		if state.TurnedOff {
			out.Image.Ready, out.Video.Ready = 0, 0
		}
		return err
	})
	return out, err
}

// visitGap joins views of Dream this close together into one visit.
const visitGap = 30 * time.Minute

// Visit notes a view of Dream and answers when the visit before this one ended.
func (s *Service) Visit(ctx context.Context, a accounts.Account, _ plugin.None) (wire.Visited, error) {
	var out wire.Visited
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_visits(account_id,visited_at) VALUES (?1,?2)
			ON CONFLICT(account_id) DO UPDATE SET since=CASE WHEN ?2-visited_at<?3 THEN since ELSE visited_at END,visited_at=?2
			RETURNING since`, a.ID, time.Now().UnixMilli(), visitGap.Milliseconds()).Scan(&out.Since)
	})
	return out, err
}

func (s *Service) LikeRates(ctx context.Context, a accounts.Account, _ plugin.None) (wire.LikeRates, error) {
	out := wire.LikeRates{Profiles: []wire.LikeRate{}, LoRAs: []wire.LikeRate{}, Tags: []wire.LikeRate{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if out.Learnt, err = learn.AxisScores(ctx, tx, a.ID, s.Compare(), 0); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `WITH outcomes AS (
			SELECT m.id,m.model,dm.choice='like' AS liked FROM dream_cards c
			 JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND c.source!='character' AND c.status='decided' AND dm.choice IN ('like','pass')
			ORDER BY c.decided_at DESC LIMIT 500
		)
		SELECT 'model',model,sum(liked),count(*) FROM outcomes GROUP BY model
		UNION ALL SELECT 'lora',l.name,sum(o.liked),count(*) FROM outcomes o JOIN media_loras l ON l.media_id=o.id
		 GROUP BY l.name ORDER BY 1,2 LIMIT 500`, a.ID)
		if err != nil {
			return err
		}
		if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
			var item wire.LikeRate
			var category string
			if err := rows.Scan(&category, &item.Name, &item.Liked, &item.Decided); err != nil {
				return none, err
			}
			if category == "model" {
				out.Profiles = append(out.Profiles, item)
				return none, nil
			}
			top := 0.0
			for attr, score := range out.Learnt {
				if strength, found := strings.CutPrefix(attr, "strength:"+item.Name+"@"); found && score > top {
					top = score
					item.Strength, _ = strconv.ParseFloat(strength, 64)
				}
			}
			out.LoRAs = append(out.LoRAs, item)
			return none, nil
		}); err != nil {
			return err
		}
		// The most judged caption tags.
		rated, err := tx.QueryContext(ctx, `SELECT t.tag,sum(o.liked),count(*) FROM (
			SELECT m.id,dm.choice='like' AS liked FROM dream_cards c
			 JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND c.source!='character' AND c.status='decided' AND dm.choice IN ('like','pass')
			ORDER BY c.decided_at DESC LIMIT 500
		) o JOIN media_tags t ON t.media_id=o.id GROUP BY t.tag ORDER BY 3 DESC,1 LIMIT 100`, a.ID)
		if err != nil {
			return err
		}
		if out.Tags, err = database.Collect(rated, func(rows *sql.Rows) (item wire.LikeRate, err error) {
			return item, rows.Scan(&item.Name, &item.Liked, &item.Decided)
		}); err != nil {
			return err
		}
		latest := `SELECT m.id,v.vector FROM media m JOIN media_vectors v ON v.media_id=m.id
			WHERE m.account_id=? AND m.kind='image' AND m.deleted_at IS NULL AND %s ORDER BY m.id DESC LIMIT ?`
		if out.Alike.Likes, err = learn.Alike(ctx, tx, fmt.Sprintf(latest, "m.verdict='star'"), a.ID, 2*learn.SameWindow); err != nil {
			return err
		}
		out.Alike.Results, err = learn.Alike(ctx, tx, fmt.Sprintf(latest, "m.origin NOT IN ('upload','share','import','civitai','reddit')"), a.ID, 2*learn.SameWindow)
		return err
	})
	for i, p := range out.Profiles {
		out.Profiles[i].ModelName = modelnames.Of(ctx, s.Store.Models, p.Name)
	}
	return out, err
}

// WithdrawFailed takes every failed card out of the deck rather than retrying it.
func (s *Service) WithdrawFailed(ctx context.Context, a accounts.Account, _ plugin.None) (wire.Withdrawn, error) {
	var ids []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id FROM dream_cards WHERE account_id=? AND status='failed'", a.ID)
		if err != nil {
			return err
		}
		ids, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	if err == nil {
		err = s.Withdraw(ctx, a.ID, "failed", ids)
	}
	return wire.Withdrawn{Withdrawn: len(ids)}, err
}
