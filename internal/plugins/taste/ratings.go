package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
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
		&width, &height, &loras, &item.caption, &tags, &item.origin); err != nil {
		return item, err
	}
	item.setTags(tags)
	item.shape, item.resolution = taste.Orientation(width, height), taste.Resolution(width, height)
	return item, json.Unmarshal([]byte(loras), &item.loras)
}

// Taste reads an account's ratings in two parts: those of the last ratedWithin, sampled evenly
// once there are more than recent so one busy day can't outweigh the rest, and a steady sample of
// older likes, so long-held favourites keep counting beside new ones. Each rating weighs the same
// either way; the order deals one older like after every olderAfter recent ratings, which
// Inspiration keeps among prompts liked as much.
const (
	ratedWithin = 14 * 24 * time.Hour
	olderAfter  = 3
)

// A reading is how many recent ratings and older likes Taste reads at most.
type reading struct{ recent, older int }

var (
	profileReading     = reading{recent: 240, older: 80}
	inspirationReading = reading{recent: 1500, older: 500}
)

func (s *service) samples(ctx context.Context, account int64) ([]sample, Preferences, error) {
	return s.rated(ctx, account, profileReading)
}

// rated reads the account's rated media (Dream's deleted discards too) as reading picks them, as
// rated, and what it made as creations weigh it, with its effective preferences.
func (s *service) rated(ctx context.Context, account int64, read reading) ([]sample, Preferences, error) {
	var samples []sample
	var p Preferences
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		// Ratings are picked first, so only they read their LoRAs. Ordering by a hash of the media
		// ID samples evenly and stays put as ratings come and go.
		rows, err := tx.QueryContext(ctx, `
			WITH state AS (SELECT verdict_cursor FROM taste_resets WHERE account_id=?1),
			rated(id,at,weight) AS (
			  SELECT m.id,coalesce(nullif((SELECT created_at FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1),0),m.created_at),
			         CASE m.verdict WHEN 'star' THEN 1.0 ELSE -1.0 END
			    FROM media m WHERE m.account_id=?1 AND m.verdict != 'neutral' AND `+verdictTeaches+` AND (NOT EXISTS(SELECT 1 FROM state)
			    OR EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=m.id AND id>(SELECT verdict_cursor FROM state)))
			  UNION ALL
			  SELECT c.media_id,r.created_at,c.weight FROM taste_choices c JOIN taste_ratings r ON r.id=c.rating_id
			    JOIN media m ON m.id=c.media_id AND m.account_id=?1 WHERE r.account_id=?1),
			recent AS (SELECT * FROM rated WHERE at>=?3 ORDER BY (id*2654435761)%4294967296 LIMIT ?2),
			older AS (SELECT * FROM rated WHERE at<?3 AND weight>0 ORDER BY (id*2654435761)%4294967296 LIMIT ?4),
			picked(id,at,weight,turn) AS (
			  SELECT id,at,weight,row_number() OVER (ORDER BY at DESC,id DESC) FROM recent
			  UNION ALL
			  SELECT id,at,weight,?5*row_number() OVER (ORDER BY at DESC,id DESC)+0.5 FROM older)
			SELECT m.id,m.prompt,m.title,m.model,p.at,p.weight,m.kind,m.path,m.width,m.height,
			       (SELECT json_group_array(name) FROM media_loras WHERE media_id=m.id),m.caption,m.tags,m.origin
			  FROM picked p JOIN media m ON m.id=p.id WHERE NOT refused(m.prompt) ORDER BY p.turn`,
			account, read.recent, time.Now().Add(-ratedWithin).UnixMilli(), read.older, olderAfter)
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
