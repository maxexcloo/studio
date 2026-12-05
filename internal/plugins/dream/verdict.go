package dream

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store"
)

type feedback struct {
	Action   string            `json:"action"`
	WinnerID int64             `json:"winnerId,omitempty"`
	Ratings  map[int64]float64 `json:"ratings,omitempty"`
}

var errVerdict = errors.New("invalid verdict for this Dream card")

func (v feedback) weigh(ids []int64) (map[int64]float64, error) {
	if len(ids) == 0 {
		return nil, errConflict
	}
	weights := map[int64]float64{}
	if v.Action == "winner" {
		if len(ids) != 2 || !slices.Contains(ids, v.WinnerID) || len(v.Ratings) != 0 {
			return nil, errVerdict
		}
		weights[v.WinnerID] = 1
		return weights, nil
	}
	if v.WinnerID != 0 {
		return nil, errVerdict
	}
	if v.Action == "rate" {
		if len(v.Ratings) == 0 || len(v.Ratings) > len(ids) {
			return nil, errVerdict
		}
		for id, score := range v.Ratings {
			if !slices.Contains(ids, id) || score < -1 || score > 1 {
				return nil, errVerdict
			}
			if score != 0 {
				weights[id] = score / float64(len(v.Ratings))
			}
		}
		return weights, nil
	}
	if len(v.Ratings) != 0 {
		return nil, errVerdict
	}
	weight := map[string]float64{"keep": 1, "love": 2, "pass": -.35, "tie": .5, "neither": -1}[v.Action]
	if weight == 0 || ((v.Action == "tie" || v.Action == "neither") && len(ids) < 2) {
		return nil, errVerdict
	}
	for _, id := range ids {
		weights[id] = weight / float64(len(ids))
	}
	return weights, nil
}

func (s *service) verdict(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	var vote feedback
	if !plugin.Decode(w, r, &vote) {
		return
	}
	ctx := r.Context()
	var variation int64
	var kept []int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var c card
		if err := tx.QueryRowContext(ctx, `SELECT status,kind,prompt,format,project_id,provider FROM dream_cards WHERE id=? AND account_id=?`, id, a.ID).
			Scan(&c.Status, &c.Kind, &c.Prompt, &c.Format, &c.ProjectID, &c.Provider); err != nil {
			return err
		}
		if c.Status != "ready" {
			return errConflict
		}
		ids, err := resultIDs(ctx, tx, id, a.ID)
		if err != nil {
			return err
		}
		if len(ids) != members(c.Format) {
			return errConflict
		}
		weights, err := vote.weigh(ids)
		if err != nil {
			return err
		}
		var rating *int64
		if len(weights) != 0 {
			n, err := taste.RecordDream(ctx, tx, a.ID, weights)
			if err != nil {
				return err
			}
			rating = &n
		}
		for _, media := range ids {
			if weights[media] > 0 {
				kept = append(kept, media)
				if _, err := tx.ExecContext(ctx, "UPDATE media SET hidden=0 WHERE id=? AND account_id=?", media, a.ID); err != nil {
					return err
				}
			}
		}
		now := time.Now().UnixMilli()
		if _, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='decided',verdict=?,rating_id=?,decided_at=? WHERE id=?`,
			vote.Action, rating, now, id); err != nil {
			return err
		}
		if vote.Action == "love" {
			err = tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,source_id,parent_card,created_at,project_id,provider)
				VALUES (?,'pair',?,'pending',?,'Growing an idea you loved',?,?,?,?,?) RETURNING id`, a.ID, c.Kind, c.Prompt, ids[0], id, now, c.ProjectID, c.Provider).Scan(&variation)
		}
		return err
	})
	if errors.Is(err, errVerdict) {
		plugin.Problem(w, 400, err.Error())
		return
	}
	if replyError(w, err) {
		s.Publish(a.ID, "card", map[string]any{"id": id, "status": "decided", "verdict": vote.Action, "tasteChanged": true, "galleryAdded": kept})
		if variation != 0 {
			s.Publish(a.ID, "card", map[string]any{"id": variation, "status": "pending"})
		}
		s.signal(a.ID)
		w.WriteHeader(204)
	}
}

func resultIDs(ctx context.Context, tx *sql.Tx, cardID, account int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.id FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		JOIN json_each(j.result_ids) result JOIN media m ON m.id=result.value
		WHERE d.card_id=? AND d.active=1 AND m.account_id=? AND m.deleted_at IS NULL ORDER BY j.id,result.key`, cardID, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *service) undo(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var cancelled, removed, galleryRemoved []int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var rating *int64
		var status string
		if err := tx.QueryRowContext(ctx, "SELECT status,rating_id FROM dream_cards WHERE id=? AND account_id=?", id, a.ID).
			Scan(&status, &rating); err != nil {
			return err
		}
		if status != "decided" {
			return errConflict
		}
		rows, err := tx.QueryContext(ctx, `SELECT c.id,c.status,d.job_id FROM dream_cards c LEFT JOIN dream_jobs d ON c.id=d.card_id AND d.active=1
			WHERE c.parent_card=? AND c.status!='withdrawn'`, id)
		if err != nil {
			return err
		}
		for rows.Next() {
			var child int64
			var state string
			var job *int64
			if err := rows.Scan(&child, &state, &job); err != nil {
				rows.Close()
				return err
			}
			if state == "decided" {
				rows.Close()
				return errConflict
			}
			if !slices.Contains(removed, child) {
				removed = append(removed, child)
			}
			if job != nil {
				cancelled = append(cancelled, *job)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		if rating != nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM taste_ratings WHERE id=? AND account_id=?", *rating, a.ID); err != nil {
				return err
			}
		}
		hidden, err := tx.QueryContext(ctx, `UPDATE media SET hidden=1 WHERE account_id=? AND hidden=0 AND id IN (
			SELECT result.value FROM dream_jobs d JOIN jobs j ON j.id=d.job_id JOIN json_each(j.result_ids) result
			WHERE d.card_id=? AND d.active=1) RETURNING id`, a.ID, id)
		if err != nil {
			return err
		}
		for hidden.Next() {
			var mediaID int64
			if err := hidden.Scan(&mediaID); err != nil {
				hidden.Close()
				return err
			}
			galleryRemoved = append(galleryRemoved, mediaID)
		}
		if err := hidden.Err(); err != nil {
			hidden.Close()
			return err
		}
		hidden.Close()
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='withdrawn' WHERE parent_card=? AND status!='withdrawn'", id); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE dream_cards SET status='ready',verdict='',decided_at=NULL,rating_id=NULL WHERE id=?", id)
		return err
	})
	if replyError(w, err) {
		for _, job := range cancelled {
			_, _ = s.Queue.Cancel(s.Context, a.ID, job)
		}
		for _, child := range removed {
			s.Publish(a.ID, "card", map[string]any{"id": child, "status": "withdrawn"})
		}
		s.Publish(a.ID, "card", map[string]any{"id": id, "status": "ready", "tasteChanged": true, "galleryRemoved": galleryRemoved})
		s.signal(a.ID)
		w.WriteHeader(204)
	}
}

func (s *service) retry(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var changed []int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE dream_cards SET status='pending',error='' WHERE account_id=? AND status='failed' RETURNING id`, a.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			changed = append(changed, id)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for _, id := range changed {
			if _, err := tx.ExecContext(ctx, "UPDATE dream_jobs SET active=0 WHERE card_id=?", id); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, `UPDATE dream_accounts SET status=CASE WHEN paused THEN 'paused' ELSE 'learning' END,error='',version=version+1 WHERE account_id=?`, a.ID)
		return err
	})
	if replyError(w, err) {
		for _, id := range changed {
			s.Publish(a.ID, "card", map[string]any{"id": id, "status": "pending"})
		}
		s.signal(a.ID)
		w.WriteHeader(204)
	}
}
