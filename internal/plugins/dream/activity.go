package dream

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// kindCount counts the Dream feed's cards and, apart, the comparisons and sets ready to judge; Failed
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
		sum(status IN ('pending','generating') AND source!='comparison'),sum(status='failed'),sum(status='ready' AND apart)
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
func (s *service) cardCounts(w http.ResponseWriter, r *http.Request, a store.Account) {
	var out deckCounts
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		state, err := s.readState(r.Context(), tx, a)
		if err != nil {
			return err
		}
		out, err = s.deck(r.Context(), tx, a.ID)
		if state.off {
			out.Image.Ready, out.Video.Ready = 0, 0
		}
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, out)
	}
}

// visitGap joins views of Dream this close together into one visit.
const visitGap = 30 * time.Minute

// visit notes a view of Dream and answers when the visit before this one ended.
func (s *service) visit(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var since *int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_visits(account_id,visited_at) VALUES (?1,?2)
			ON CONFLICT(account_id) DO UPDATE SET since=CASE WHEN ?2-visited_at<?3 THEN since ELSE visited_at END,visited_at=?2
			RETURNING since`, a.ID, time.Now().UnixMilli(), visitGap.Milliseconds()).Scan(&since)
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"since": since})
	}
}

func (s *service) notes(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "card")
	if !ok {
		return
	}
	var input struct {
		Text string `json:"text"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(input.Text) > 16<<10 {
		plugin.Problem(w, http.StatusBadRequest, "Dream notes are limited to 16 KiB")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET notes=? WHERE id=? AND account_id=? AND status!='withdrawn'
			RETURNING id`, input.Text, id, a.ID).Scan(&id)
	})
	if replyError(w, err) {
		s.Publish(a.ID, "card", map[string]any{"id": id, "notes": input.Text})
		w.WriteHeader(http.StatusNoContent)
	}
}

// likeRate is how many of a model's, LoRA's or caption tag's liked and passed results were liked.
// Accepted results count for neither.
type likeRate struct {
	Name string `json:"name"`
	// Label is a model as people read it: as its Library record names it, else its ID as words.
	Label   string `json:"label,omitempty"`
	Liked   int    `json:"liked"`
	Decided int    `json:"decided"`
	// Strength is the strength comparisons favour for a LoRA, 0 without one.
	Strength float64 `json:"strength,omitempty"`
}

// sameness holds the most repeated of an account's latest liked and made images, where each has
// come to look more alike than those before.
type sameness struct {
	Likes   []int64 `json:"likes"`
	Results []int64 `json:"results"`
}

func (s *service) likeRates(w http.ResponseWriter, r *http.Request, a store.Account) {
	profiles, loras, tags := []likeRate{}, []likeRate{}, []likeRate{}
	var learnt map[string]float64
	var same sameness
	ctx := r.Context()
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if learnt, err = axisScores(ctx, tx, a.ID, s.picks); err != nil {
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
				profiles = append(profiles, item)
				continue
			}
			top := 0.0
			for attr, score := range learnt {
				if strength, found := strings.CutPrefix(attr, "strength:"+item.Name+"@"); found && score > top {
					top = score
					item.Strength, _ = strconv.ParseFloat(strength, 64)
				}
			}
			loras = append(loras, item)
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
		if tags, err = store.Collect(rated, func(rows *sql.Rows) (item likeRate, err error) {
			return item, rows.Scan(&item.Name, &item.Liked, &item.Decided)
		}); err != nil {
			return err
		}
		latest := `SELECT m.id,v.vector FROM media m JOIN media_vectors v ON v.media_id=m.id
			WHERE m.account_id=? AND m.kind='image' AND m.deleted_at IS NULL AND %s ORDER BY m.id DESC LIMIT ?`
		if same.Likes, err = alike(ctx, tx, fmt.Sprintf(latest, "m.verdict='star'"), a.ID, 2*sameWindow); err != nil {
			return err
		}
		same.Results, err = alike(ctx, tx, fmt.Sprintf(latest, "m.origin NOT IN ('upload','share','import','civitai','reddit')"), a.ID, 2*sameWindow)
		return err
	})
	for i, p := range profiles {
		if profiles[i].Label = s.Store.LibraryName(ctx, "model", p.Name); profiles[i].Label == p.Name {
			profiles[i].Label = radiance.ModelName(p.Name)
		}
	}
	if replyError(w, err) {
		// Learnt holds what comparisons taught, by model, LoRA, strength and guidance.
		plugin.JSON(w, http.StatusOK, map[string]any{"profiles": profiles, "loras": loras, "tags": tags, "learnt": learnt, "alike": same})
	}
}

// withdrawFailed takes every failed card out of the deck rather than retrying it.
func (s *service) withdrawFailed(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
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
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]int{"withdrawn": len(ids)})
	}
}
