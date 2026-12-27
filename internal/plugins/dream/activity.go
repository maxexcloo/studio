package dream

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// kindCount counts the Dream feed's cards and, apart, the comparisons ready to judge; Failed
// counts both, as Retry makes both again.
type kindCount struct {
	Ready       int `json:"ready"`
	Pending     int `json:"pending"`
	Failed      int `json:"failed"`
	Comparisons int `json:"comparisons"`
	// Error is why the newest failed card failed.
	Error string `json:"error,omitempty"`
}

type deckCounts struct {
	Image kindCount `json:"image"`
	Video kindCount `json:"video"`
}

func (s *service) deck(ctx context.Context, tx *sql.Tx, account int64) (deckCounts, error) {
	var counts deckCounts
	rows, err := tx.QueryContext(ctx, `SELECT kind,sum(status='ready' AND NOT apart),
		sum(status='generating' AND source!='comparison'),sum(status='failed'),sum(status='ready' AND apart)
		FROM (SELECT c.*,`+apart+` AS apart FROM dream_cards c WHERE c.account_id=? AND c.status IN ('ready','pending','generating','failed'))
		GROUP BY kind`, account)
	if err != nil {
		return counts, err
	}
	defer rows.Close()
	for rows.Next() {
		var kind string
		var count kindCount
		if err := rows.Scan(&kind, &count.Ready, &count.Pending, &count.Failed, &count.Comparisons); err != nil {
			return counts, err
		}
		if kind == "image" {
			counts.Image = count
		} else if kind == "video" {
			counts.Video = count
		}
	}
	if err := rows.Err(); err != nil {
		return counts, err
	}
	for kind, count := range map[string]*kindCount{"image": &counts.Image, "video": &counts.Video} {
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

// cardCounts counts the header's badges; the deck shows nothing while Dream is off.
func (s *service) cardCounts(ctx context.Context, a store.Account, _ plugin.None) (deckCounts, error) {
	var out deckCounts
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		out, err = s.deck(ctx, tx, a.ID)
		if state.off {
			out.Image.Ready, out.Video.Ready = 0, 0
		}
		return err
	})
	return out, err
}

// visitGap joins views of Dream this close together into one visit.
const visitGap = 30 * time.Minute

type visited struct {
	Since *int64 `json:"since"`
}

// visit notes a view of Dream and answers when the visit before this one ended.
func (s *service) visit(ctx context.Context, a store.Account, _ plugin.None) (visited, error) {
	var out visited
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_visits(account_id,visited_at) VALUES (?1,?2)
			ON CONFLICT(account_id) DO UPDATE SET since=CASE WHEN ?2-visited_at<?3 THEN since ELSE visited_at END,visited_at=?2
			RETURNING since`, a.ID, time.Now().UnixMilli(), visitGap.Milliseconds()).Scan(&out.Since)
	})
	return out, err
}

type noteForm struct {
	named
	Text string `json:"text"`
}

func (s *service) notes(ctx context.Context, a store.Account, in noteForm) (plugin.None, error) {
	if len(in.Text) > 16<<10 {
		return plugin.None{}, plugin.ToolError{Message: "Dream notes are limited to 16 KiB"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET notes=? WHERE id=? AND account_id=? AND status!='withdrawn'
			RETURNING id`, in.Text, in.ID, a.ID).Scan(&in.ID)
	})
	if err == nil {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: in.ID, Notes: &in.Text})
	}
	return plugin.None{}, err
}

// likeRate is how many of a model's, LoRA's or caption tag's liked and passed results were liked.
// Accepted results count for neither.
type likeRate struct {
	Name string `json:"name"`
	// ModelName is a model as people read it.
	ModelName string `json:"modelName,omitempty"`
	Liked     int    `json:"liked"`
	Decided   int    `json:"decided"`
	// Strength is the strength comparisons favour for a LoRA, 0 without one.
	Strength float64 `json:"strength,omitempty"`
}

// sameness holds the most repeated of an account's latest liked and made images, where each has
// come to look more alike than those before.
type sameness struct {
	Likes   []int64 `json:"likes"`
	Results []int64 `json:"results"`
}

type likeRates struct {
	Profiles []likeRate `json:"profiles"`
	LoRAs    []likeRate `json:"loras"`
	Tags     []likeRate `json:"tags"`
	// Learnt holds what comparisons taught, by model, LoRA, strength and guidance.
	Learnt map[string]float64 `json:"learnt"`
	Alike  sameness           `json:"alike"`
}

func (s *service) likeRates(ctx context.Context, a store.Account, _ plugin.None) (likeRates, error) {
	out := likeRates{Profiles: []likeRate{}, LoRAs: []likeRate{}, Tags: []likeRate{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if out.Learnt, err = axisScores(ctx, tx, a.ID, s.picks, 0); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `WITH outcomes AS (
			SELECT m.id,m.model,dm.choice='like' AS liked FROM dream_cards c
			 JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND c.status='decided' AND dm.choice IN ('like','pass')
			ORDER BY c.decided_at DESC LIMIT 500
		)
		SELECT 'model',model,sum(liked),count(*) FROM outcomes GROUP BY model
		UNION ALL SELECT 'lora',l.name,sum(o.liked),count(*) FROM outcomes o JOIN media_loras l ON l.media_id=o.id
		 GROUP BY l.name ORDER BY 1,2 LIMIT 500`, a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item likeRate
			var category string
			if err := rows.Scan(&category, &item.Name, &item.Liked, &item.Decided); err != nil {
				return err
			}
			if category == "model" {
				out.Profiles = append(out.Profiles, item)
				continue
			}
			top := 0.0
			for attr, score := range out.Learnt {
				if strength, found := strings.CutPrefix(attr, "strength:"+item.Name+"@"); found && score > top {
					top = score
					item.Strength, _ = strconv.ParseFloat(strength, 64)
				}
			}
			out.LoRAs = append(out.LoRAs, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		// The most judged caption tags.
		rated, err := tx.QueryContext(ctx, `SELECT t.tag,sum(o.liked),count(*) FROM (
			SELECT m.id,dm.choice='like' AS liked FROM dream_cards c
			 JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND c.status='decided' AND dm.choice IN ('like','pass')
			ORDER BY c.decided_at DESC LIMIT 500
		) o JOIN media_tags t ON t.media_id=o.id GROUP BY t.tag ORDER BY 3 DESC,1 LIMIT 100`, a.ID)
		if err != nil {
			return err
		}
		if out.Tags, err = store.Collect(rated, func(rows *sql.Rows) (item likeRate, err error) {
			return item, rows.Scan(&item.Name, &item.Liked, &item.Decided)
		}); err != nil {
			return err
		}
		latest := `SELECT m.id,v.vector FROM media m JOIN media_vectors v ON v.media_id=m.id
			WHERE m.account_id=? AND m.kind='image' AND m.deleted_at IS NULL AND %s ORDER BY m.id DESC LIMIT ?`
		if out.Alike.Likes, err = alike(ctx, tx, fmt.Sprintf(latest, "m.verdict='star'"), a.ID, 2*sameWindow); err != nil {
			return err
		}
		out.Alike.Results, err = alike(ctx, tx, fmt.Sprintf(latest, "m.origin NOT IN ('upload','share','import','civitai','reddit')"), a.ID, 2*sameWindow)
		return err
	})
	for i, p := range out.Profiles {
		out.Profiles[i].ModelName = radiance.NameOfModel(ctx, s.Store, p.Name)
	}
	return out, err
}

type withdrawn struct {
	Withdrawn int `json:"withdrawn"`
}

// withdrawFailed takes every failed card out of the deck rather than retrying it.
func (s *service) withdrawFailed(ctx context.Context, a store.Account, _ plugin.None) (withdrawn, error) {
	var ids []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id FROM dream_cards WHERE account_id=? AND status='failed'", a.ID)
		if err != nil {
			return err
		}
		ids, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	if err == nil {
		err = s.withdraw(ctx, a.ID, "failed", ids)
	}
	return withdrawn{len(ids)}, err
}
