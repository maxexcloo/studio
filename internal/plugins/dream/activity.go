package dream

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// kindCount counts the Dream feed's cards and, apart, the comparisons ready to judge.
type kindCount struct {
	Ready       int `json:"ready"`
	Pending     int `json:"pending"`
	Failed      int `json:"failed"`
	Comparisons int `json:"comparisons"`
}

type deckCounts struct {
	Image kindCount `json:"image"`
	Video kindCount `json:"video"`
}

func (s *service) deck(ctx context.Context, tx *sql.Tx, account int64) (deckCounts, error) {
	var counts deckCounts
	rows, err := tx.QueryContext(ctx, `SELECT kind,sum(status='ready' AND source!='comparison'),
		sum(status IN ('pending','generating') AND source!='comparison'),sum(status='failed' AND source!='comparison'),sum(status='ready' AND source='comparison')
		FROM dream_cards WHERE account_id=? AND status IN ('ready','pending','generating','failed') GROUP BY kind`, account)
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
	return counts, rows.Err()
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
		if !state.Effective.Enabled {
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
	id, ok := cardID(w, r)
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

func (s *service) setReview(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	var input struct {
		Score *int   `json:"score"`
		Note  string `json:"note,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if (input.Score != nil && (*input.Score < 1 || *input.Score > 10)) || len(input.Note) > 16<<10 {
		plugin.Problem(w, http.StatusBadRequest, "Provide a score from 1 to 10 and a note up to 16 KiB")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET review_score=?,review_note=?
			WHERE id=? AND account_id=? AND status IN ('ready','decided','failed') RETURNING id`,
			input.Score, input.Note, id, a.ID).Scan(&id)
	})
	if replyError(w, err) {
		s.Publish(a.ID, "card", map[string]any{"id": id, "reviewScore": input.Score, "reviewNote": input.Note})
		w.WriteHeader(http.StatusNoContent)
	}
}

type weeklyCount struct {
	Kind    string `json:"kind"`
	Created int    `json:"created"`
	Decided int    `json:"decided"`
	Kept    int    `json:"kept"`
}

type weekResult struct {
	CardID  int64  `json:"cardId"`
	MediaID int64  `json:"mediaId"`
	Model   string `json:"model"`
	Kind    string `json:"kind"`
}

// digestRow is a model or LoRA with its kept and passed results this week.
type digestRow struct {
	Name   string `json:"name"`
	Kept   int    `json:"kept"`
	Passed int    `json:"passed"`
}

// weekNext is what Dream leans on next: its active projects, its explore share and best models.
type weekNext struct {
	Projects []string `json:"projects"`
	Explore  float64  `json:"explore"`
	Models   []string `json:"models"`
}

type reasonCount struct {
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

// week is Dream › This Week: the last seven days of cards and verdicts, the best keep rates, why
// results were passed, and what Dream leans on next.
func (s *service) week(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	from := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -6).UnixMilli()
	counts, highlights := []weeklyCount{}, []weekResult{}
	best := map[string][]digestRow{"models": {}, "loras": {}}
	reasons := []reasonCount{}
	var kept, passed int
	var next weekNext
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT c.kind,count(*),sum(c.status='decided'),
			sum(c.status='decided' AND EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice IN ('keep','like')))
			FROM dream_cards c WHERE c.account_id=? AND c.created_at>=? AND c.status!='withdrawn'
			GROUP BY c.kind ORDER BY c.kind`, a.ID, from)
		if err != nil {
			return err
		}
		for rows.Next() {
			var c weeklyCount
			if err := rows.Scan(&c.Kind, &c.Created, &c.Decided, &c.Kept); err != nil {
				rows.Close()
				return err
			}
			counts = append(counts, c)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		top, err := tx.QueryContext(ctx, `SELECT c.id,x.id,x.model,x.kind FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
			JOIN media x ON x.id=m.media_id WHERE c.account_id=?1 AND x.account_id=?1 AND c.decided_at>=?2
			AND m.choice IN ('keep','like') AND NOT x.hidden AND x.deleted_at IS NULL
			ORDER BY m.choice='like' DESC,x.verdict='like' DESC,coalesce(m.review_score,0) DESC,c.decided_at DESC,x.id LIMIT 12`, a.ID, from)
		if err != nil {
			return err
		}
		for top.Next() {
			var item weekResult
			if err := top.Scan(&item.CardID, &item.MediaID, &item.Model, &item.Kind); err != nil {
				top.Close()
				return err
			}
			highlights = append(highlights, item)
		}
		if err := errors.Join(top.Err(), top.Close()); err != nil {
			return err
		}
		rates, err := tx.QueryContext(ctx, `WITH judged AS (
			SELECT x.model,x.params,m.choice!='pass' AS kept FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
			JOIN media x ON x.id=m.media_id WHERE c.account_id=?1 AND c.decided_at>=?2 AND m.choice!=''
		), adapters AS (
			SELECT kept,coalesce(json_extract(l.value,'$.name'),l.value) AS name FROM judged, json_each(judged.params,'$.loras') l
		)
		SELECT 'models',model,sum(kept),sum(NOT kept) FROM judged GROUP BY model HAVING count(*)>=2
		UNION ALL SELECT 'loras',name,sum(kept),sum(NOT kept) FROM adapters WHERE name!='' GROUP BY name HAVING count(*)>=2
		ORDER BY 1,2`, a.ID, from)
		if err != nil {
			return err
		}
		for rates.Next() {
			var group string
			var row digestRow
			if err := rates.Scan(&group, &row.Name, &row.Kept, &row.Passed); err != nil {
				rates.Close()
				return err
			}
			best[group] = append(best[group], row)
		}
		if err := errors.Join(rates.Err(), rates.Close()); err != nil {
			return err
		}
		for _, group := range []string{"models", "loras"} {
			slices.SortStableFunc(best[group], func(x, y digestRow) int {
				return cmp.Compare(float64(y.Kept)/float64(y.Kept+y.Passed), float64(x.Kept)/float64(x.Kept+x.Passed))
			})
			best[group] = best[group][:min(5, len(best[group]))]
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(CASE WHEN m.choice IN ('keep','like') THEN 1 END),count(CASE m.choice WHEN 'pass' THEN 1 END)
			FROM dream_cards c JOIN dream_members m ON m.card_id=c.id WHERE c.account_id=? AND c.decided_at>=?`, a.ID, from).Scan(&kept, &passed); err != nil {
			return err
		}
		why, err := tx.QueryContext(ctx, `SELECT pass_reason,count(*) FROM dream_cards WHERE account_id=? AND decided_at>=? AND pass_reason!=''
			GROUP BY pass_reason ORDER BY 2 DESC,1`, a.ID, from)
		if err != nil {
			return err
		}
		for why.Next() {
			var row reasonCount
			if err := why.Scan(&row.Reason, &row.Count); err != nil {
				why.Close()
				return err
			}
			reasons = append(reasons, row)
		}
		if err := errors.Join(why.Err(), why.Close()); err != nil {
			return err
		}
		state, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		share, err := exploreShare(ctx, tx, a.ID, state.Effective.Exploration)
		if err != nil {
			return err
		}
		projects := []string{}
		names, err := tx.QueryContext(ctx, `SELECT name FROM dream_projects WHERE account_id=? AND enabled AND NOT archived ORDER BY favoured DESC,id`, a.ID)
		if err != nil {
			return err
		}
		for names.Next() {
			var name string
			if err := names.Scan(&name); err != nil {
				names.Close()
				return err
			}
			projects = append(projects, name)
		}
		names.Close()
		models := []string{}
		for _, row := range best["models"] {
			models = append(models, row.Name)
		}
		next = weekNext{Projects: projects, Explore: math.Round(share*100) / 100, Models: models}
		return names.Err()
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"from": from, "counts": counts, "highlights": highlights,
			"kept": kept, "passed": passed, "best": best, "reasons": reasons, "next": next})
	}
}

type keepRate struct {
	Name    string `json:"name"`
	Kept    int    `json:"kept"`
	Decided int    `json:"decided"`
}

func (s *service) keepRates(w http.ResponseWriter, r *http.Request, a store.Account) {
	profiles, loras := []keepRate{}, []keepRate{}
	var learnt map[string]float64
	ctx := r.Context()
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if learnt, err = axisScores(ctx, tx, a.ID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `WITH outcomes AS (
			SELECT m.id,m.model,m.params,dm.choice!='pass' AS kept FROM dream_cards c
			 JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND c.status='decided' AND dm.choice!=''
			ORDER BY c.decided_at DESC LIMIT 500
		), adapters AS (
			SELECT o.id,o.kept,CAST(json_extract(o.params,'$.lora') AS TEXT) AS name FROM outcomes o
			 WHERE json_type(o.params,'$.lora')='text'
			UNION SELECT o.id,o.kept,CASE WHEN typeof(l.key)='text' THEN l.key
			 WHEN l.type='text' THEN l.value WHEN l.type='object' THEN json_extract(l.value,'$.name') END
			FROM outcomes o, json_each(o.params,'$.loras') l
		)
		SELECT 'model',model,sum(kept),count(*) FROM outcomes GROUP BY model
		UNION ALL SELECT 'lora',name,sum(kept),count(*) FROM adapters WHERE name IS NOT NULL AND name!=''
		 GROUP BY name ORDER BY 1,2 LIMIT 500`, a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item keepRate
			var category string
			if err := rows.Scan(&category, &item.Name, &item.Kept, &item.Decided); err != nil {
				return err
			}
			if category == "model" {
				profiles = append(profiles, item)
			} else {
				loras = append(loras, item)
			}
		}
		return rows.Err()
	})
	if replyError(w, err) {
		// Learnt holds what comparisons taught, by model, LoRA, strength, steps and guidance.
		plugin.JSON(w, http.StatusOK, map[string]any{"profiles": profiles, "loras": loras, "learnt": learnt})
	}
}
