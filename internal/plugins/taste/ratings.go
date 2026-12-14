package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type rating struct {
	WinnerID int64   `json:"winnerId,omitempty"`
	OtherID  int64   `json:"otherId,omitempty"`
	SetID    int64   `json:"setId,omitempty"`
	Score    float64 `json:"score,omitempty"`
}

func (s *service) addRating(w http.ResponseWriter, r *http.Request, a store.Account) {
	var vote rating
	if !plugin.Decode(w, r, &vote) {
		return
	}
	pair := vote.WinnerID > 0 && vote.OtherID > 0 && vote.WinnerID != vote.OtherID && vote.SetID == 0 && vote.Score == 0
	set := vote.WinnerID == 0 && vote.OtherID == 0 && vote.SetID > 0 && math.Abs(vote.Score) > 0 && math.Abs(vote.Score) <= 1
	if !pair && !set {
		plugin.Problem(w, 400, "Choose a winner and another item, or provide a set ID and a non-zero score from −1 to 1")
		return
	}
	ctx := r.Context()
	var id int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO taste_ratings(account_id,created_at) VALUES (?,?) RETURNING id",
			a.ID, time.Now().UnixMilli()).Scan(&id); err != nil {
			return err
		}
		if pair {
			result, err := tx.ExecContext(ctx, `INSERT INTO taste_choices
				SELECT ?, id, 1 FROM media WHERE id=? AND account_id=? AND deleted_at IS NULL
				  AND EXISTS (SELECT 1 FROM media WHERE id=? AND account_id=? AND deleted_at IS NULL)`,
				id, vote.WinnerID, a.ID, vote.OtherID, a.ID)
			return inserted(result, err)
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO taste_choices
			SELECT ?, id, ? / count(*) OVER () FROM media WHERE account_id=? AND set_id=? AND deleted_at IS NULL`,
			id, vote.Score, a.ID, vote.SetID)
		return inserted(result, err)
	})
	if respond(w, err) {
		s.Publish(a.ID, "changed", map[string]any{"ratingId": id, "action": "rated"})
		plugin.JSON(w, 201, map[string]int64{"id": id})
	}
}

func inserted(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

func (s *service) undoRating(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "rating")
	if !ok {
		return
	}
	err := s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		return inserted(tx.ExecContext(r.Context(), "DELETE FROM taste_ratings WHERE id=? AND account_id=?", id, a.ID))
	})
	if respond(w, err) {
		s.Publish(a.ID, "changed", map[string]any{"ratingId": id, "action": "undone"})
		w.WriteHeader(204)
	}
}

func respond(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, errProvider):
		plugin.Problem(w, 502, "Radiance could not analyse your preferences")
	default:
		return plugin.Respond(w, err, "Taste item not found")
	}
	return false
}

// training is what the account's ratings teach, steered by its preferences, for embedding scores.
func (s *service) training(ctx context.Context, account int64) ([]sample, error) {
	samples, p, err := s.samples(ctx, account)
	steer(samples, p)
	return samples, err
}

// samples reads the account's rated media as rated, with its preferences. What agents made over
// MCP doesn't teach Taste.
func (s *service) samples(ctx context.Context, account int64) ([]sample, Preferences, error) {
	var samples []sample
	var p Preferences
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			WITH owned AS (SELECT id,prompt,title,model,verdict,created_at,kind,path,width,height,
			    (SELECT json_group_array(name) FROM media_loras WHERE media_id=media.id) AS loras,caption,tags FROM media
			    WHERE account_id=?1 AND deleted_at IS NULL AND origin<>'mcp'),
			state AS (SELECT verdict_cursor FROM taste_resets WHERE account_id=?1)
			SELECT m.id,m.prompt,m.title,m.model,coalesce(nullif(
			       (SELECT created_at FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1),0),m.created_at),
			       CASE m.verdict WHEN 'star' THEN 1.0 ELSE -1.0 END AS weight,m.kind,m.path,m.width,m.height,m.loras,m.caption,m.tags
			  FROM owned m WHERE m.verdict != 'neutral' AND (NOT EXISTS(SELECT 1 FROM state)
			  OR EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=m.id AND id>(SELECT verdict_cursor FROM state)))
			UNION ALL
			SELECT m.id,m.prompt,m.title,m.model,r.created_at,c.weight,m.kind,m.path,m.width,m.height,m.loras,m.caption,m.tags
			  FROM taste_choices c JOIN taste_ratings r ON r.id=c.rating_id
			  JOIN owned m ON m.id=c.media_id WHERE r.account_id=?1
			ORDER BY 5 DESC, 1 DESC LIMIT 160`, account)
		if err != nil {
			return err
		}
		samples, err = store.Collect(rows, func(rows *sql.Rows) (sample, error) {
			var item sample
			var at int64
			var width, height float64
			var loras, tags string
			if err := rows.Scan(&item.id, &item.prompt, &item.title, &item.model, &at, &item.weight, &item.kind, &item.path,
				&width, &height, &loras, &item.caption, &tags); err != nil {
				return item, err
			}
			item.setTags(tags)
			item.shape = shapeOf(width, height)
			return item, json.Unmarshal([]byte(loras), &item.loras)
		})
		if err != nil {
			return err
		}
		p, err = readPreferences(ctx, tx, account)
		return err
	})
	return samples, p, err
}
