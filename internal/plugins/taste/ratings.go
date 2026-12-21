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
		// The latest ratings are picked first, so only they read their LoRAs.
		rows, err := tx.QueryContext(ctx, `
			WITH state AS (SELECT verdict_cursor FROM taste_resets WHERE account_id=?1),
			picked(id,at,weight) AS (
			  SELECT m.id,coalesce(nullif((SELECT created_at FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1),0),m.created_at),
			         CASE m.verdict WHEN 'star' THEN 1.0 ELSE -1.0 END
			    FROM media m WHERE m.account_id=?1 AND m.verdict != 'neutral' AND (NOT EXISTS(SELECT 1 FROM state)
			    OR EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=m.id AND id>(SELECT verdict_cursor FROM state)))
			  UNION ALL
			  SELECT c.media_id,r.created_at,c.weight FROM taste_choices c JOIN taste_ratings r ON r.id=c.rating_id
			    JOIN media m ON m.id=c.media_id AND m.account_id=?1 WHERE r.account_id=?1
			  ORDER BY 2 DESC, 1 DESC LIMIT ?2)
			SELECT m.id,m.prompt,m.title,m.model,p.at,p.weight,m.kind,m.path,m.width,m.height,
			       (SELECT json_group_array(name) FROM media_loras WHERE media_id=m.id),m.caption,m.tags
			  FROM picked p JOIN media m ON m.id=p.id ORDER BY p.at DESC, p.id DESC`, account, limit)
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
