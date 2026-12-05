package dream

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type kindCount struct {
	Ready   int `json:"ready"`
	Pending int `json:"pending"`
	Failed  int `json:"failed"`
}

type deckCounts struct {
	Image kindCount `json:"image"`
	Video kindCount `json:"video"`
}

func (s *service) deck(ctx context.Context, tx *sql.Tx, account int64) (deckCounts, error) {
	var counts deckCounts
	rows, err := tx.QueryContext(ctx, `SELECT kind,
		sum(status='ready'),sum(status IN ('pending','generating')),sum(status='failed')
		FROM dream_cards WHERE account_id=? AND status IN ('ready','pending','generating','failed') GROUP BY kind`, account)
	if err != nil {
		return counts, err
	}
	defer rows.Close()
	for rows.Next() {
		var kind string
		var count kindCount
		if err := rows.Scan(&kind, &count.Ready, &count.Pending, &count.Failed); err != nil {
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

func (s *service) cardCounts(w http.ResponseWriter, r *http.Request, a store.Account) {
	var out deckCounts
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		var err error
		out, err = s.deck(r.Context(), tx, a.ID)
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, out)
	}
}

func (s *service) visit(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	stamp := time.Now().UnixMilli()
	var since *int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, "SELECT (SELECT visited_at FROM dream_visits WHERE account_id=?)", a.ID).Scan(&since)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_visits VALUES (?,?)
			ON CONFLICT(account_id) DO UPDATE SET visited_at=excluded.visited_at`, a.ID, stamp)
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"since": since, "visitedAt": stamp})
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

func (s *service) week(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	from := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -6).UnixMilli()
	counts, highlights := []weeklyCount{}, []weekResult{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT c.kind,count(*),sum(c.status='decided'),
			sum(c.status='decided' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
				JOIN json_each(j.result_ids) ids JOIN media m ON m.id=ids.value
				WHERE d.card_id=c.id AND d.active AND NOT m.hidden AND m.deleted_at IS NULL))
			FROM dream_cards c WHERE c.account_id=? AND c.created_at>=? AND c.status!='withdrawn'
			GROUP BY c.kind ORDER BY c.kind`, a.ID, from)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c weeklyCount
			if err := rows.Scan(&c.Kind, &c.Created, &c.Decided, &c.Kept); err != nil {
				return err
			}
			counts = append(counts, c)
		}
		if err = rows.Err(); err != nil {
			return err
		}
		if err = rows.Close(); err != nil {
			return err
		}
		top, err := tx.QueryContext(ctx, `SELECT c.id,m.id,m.model,m.kind
			FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active AND c.status='decided'
			JOIN jobs j ON j.id=d.job_id JOIN json_each(j.result_ids) ids JOIN media m ON m.id=ids.value
			WHERE c.account_id=? AND c.decided_at>=? AND NOT m.hidden AND m.deleted_at IS NULL
			ORDER BY c.verdict='love' DESC,c.decided_at DESC,m.id LIMIT 12`, a.ID, from)
		if err != nil {
			return err
		}
		defer top.Close()
		for top.Next() {
			var item weekResult
			if err := top.Scan(&item.CardID, &item.MediaID, &item.Model, &item.Kind); err != nil {
				return err
			}
			highlights = append(highlights, item)
		}
		return top.Err()
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"from": from, "counts": counts, "highlights": highlights})
	}
}

type keepRate struct {
	Name    string `json:"name"`
	Kept    int    `json:"kept"`
	Decided int    `json:"decided"`
}

func (s *service) keepRates(w http.ResponseWriter, r *http.Request, a store.Account) {
	profiles, loras := []keepRate{}, []keepRate{}
	ctx := r.Context()
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH outcomes AS (
			SELECT m.id,m.model,m.params,NOT m.hidden AND m.deleted_at IS NULL AS kept FROM dream_cards c
			 JOIN dream_jobs d ON d.card_id=c.id AND d.active
			 JOIN jobs j ON j.id=d.job_id JOIN json_each(j.result_ids) ids JOIN media m ON m.id=ids.value
			WHERE c.account_id=? AND c.status='decided'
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
		plugin.JSON(w, http.StatusOK, map[string]any{"profiles": profiles, "loras": loras})
	}
}
