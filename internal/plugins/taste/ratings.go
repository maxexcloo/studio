package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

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
	samples, p, err := s.rated(ctx, account, inspirationRatings)
	steer(samples, p)
	return samples, err
}

// scanSample reads a sample's columns in the order both its queries list them.
func scanSample(rows *sql.Rows) (sample, error) {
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
}

// How many of the latest ratings the learnt profile reads, and how many Inspiration draws prompts from.
const (
	profileRatings     = 160
	inspirationRatings = 2000
)

func (s *service) samples(ctx context.Context, account int64) ([]sample, Preferences, error) {
	return s.rated(ctx, account, profileRatings)
}

// rated reads the account's latest rated media (Dream's deleted discards too) as rated and what it made
// as creations weigh it, with its effective preferences.
func (s *service) rated(ctx context.Context, account int64, limit int) ([]sample, Preferences, error) {
	var samples []sample
	var p Preferences
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			WITH owned AS (SELECT id,prompt,title,model,verdict,created_at,kind,path,width,height,
			    (SELECT json_group_array(name) FROM media_loras WHERE media_id=media.id) AS loras,caption,tags FROM media
			    WHERE account_id=?1),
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
			ORDER BY 5 DESC, 1 DESC LIMIT ?2`, account, limit)
		if err != nil {
			return err
		}
		if samples, err = store.Collect(rows, scanSample); err != nil {
			return err
		}
		made, err := creations(ctx, tx, account)
		if err != nil {
			return err
		}
		bound(made, samples)
		samples = append(samples, made...)
		p, _, err = effective(ctx, tx, account)
		return err
	})
	return samples, p, err
}
