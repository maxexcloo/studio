package learnt

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/store/database"
)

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
// older likes, so long-held favourites keep counting beside new ones, with as many older dislikes at most, so what
// was mostly turned down isn't remembered by its few likes alone. Both are dealt evenly
// from each olderPeriod that has any, so one busy month can't crowd out the others. Each rating weighs the same
// either way; the order deals one older like after every olderAfter recent ratings, which
// Inspiration keeps among prompts liked as much. A result both liked in Dream and starred counts once, as
// starred, so a like there weighs as much as a dislike and takes one place.
const (
	ratedWithin = 14 * 24 * time.Hour
	olderPeriod = 30 * 24 * time.Hour
	olderAfter  = 3
)

// A reading is how many recent ratings, and how many older likes and as many older dislikes, Taste reads at most.
type reading struct{ recent, older int }

var (
	profileReading     = reading{recent: 240, older: 80}
	inspirationReading = reading{recent: 1500, older: 500}
)

func (s *Service) samples(ctx context.Context, account int64) ([]sample, preferences.Preferences, error) {
	return s.rated(ctx, account, profileReading)
}

// rated reads the account's rated media (Dream's deleted discards too) as reading picks them, as
// rated, and what it made as creations weigh it, with its effective preferences.
func (s *Service) rated(ctx context.Context, account int64, read reading) ([]sample, preferences.Preferences, error) {
	var samples []sample
	var p preferences.Preferences
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		// Ratings are picked first, so only they read their LoRAs. Ordering by a hash of the media
		// ID samples evenly and stays put as ratings come and go.
		rows, err := tx.QueryContext(ctx, `
			WITH state AS (SELECT verdict_cursor FROM taste_resets WHERE account_id=?1),
			judged(id,at,weight) AS (
			  SELECT m.id,coalesce(nullif((SELECT created_at FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1),0),m.created_at),
			         CASE m.verdict WHEN 'star' THEN 1.0 ELSE -1.0 END
			    FROM media m WHERE m.account_id=?1 AND m.verdict != 'neutral' AND `+VerdictTeaches+` AND (NOT EXISTS(SELECT 1 FROM state)
			    OR EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=m.id AND id>(SELECT verdict_cursor FROM state)))),
			rated(id,at,weight) AS (
			  SELECT id,at,weight FROM judged
			  UNION ALL
			  SELECT c.media_id,r.created_at,c.weight FROM taste_choices c JOIN taste_ratings r ON r.id=c.rating_id
			    JOIN media m ON m.id=c.media_id AND m.account_id=?1 WHERE r.account_id=?1 AND c.media_id NOT IN (SELECT id FROM judged)),
			recent AS (SELECT * FROM rated WHERE at>=?3 ORDER BY (id*2654435761)%4294967296 LIMIT ?2),
			older AS (SELECT id,at,weight FROM (SELECT *,row_number() OVER (PARTITION BY weight>0 ORDER BY nth,(id*2654435761)%4294967296) AS place FROM (
			  SELECT *,row_number() OVER (PARTITION BY weight>0,at/?6 ORDER BY (id*2654435761)%4294967296) AS nth FROM rated WHERE at<?3)) WHERE place<=?4),
			picked(id,at,weight,turn) AS (
			  SELECT id,at,weight,row_number() OVER (ORDER BY at DESC,id DESC) FROM recent
			  UNION ALL
			  SELECT id,at,weight,?5*row_number() OVER (PARTITION BY weight>0 ORDER BY at DESC,id DESC)+0.5 FROM older)
			SELECT m.id,m.prompt,m.title,m.model,p.at,p.weight,m.kind,m.path,m.width,m.height,
			       (SELECT json_group_array(name) FROM media_loras WHERE media_id=m.id),m.caption,m.tags,m.origin
			  FROM picked p JOIN media m ON m.id=p.id ORDER BY p.turn`,
			account, read.recent, time.Now().Add(-ratedWithin).UnixMilli(), read.older, olderAfter, olderPeriod.Milliseconds())
		if err != nil {
			return err
		}
		if samples, err = database.Collect(rows, scanSample); err != nil {
			return err
		}
		made, err := creations(ctx, tx, account)
		if err != nil {
			return err
		}
		bound(made, samples)
		samples = append(samples, made...)
		p, _, err = preferences.Effective(ctx, tx, account)
		return err
	})
	return samples, p, err
}

// setTags reads the caption tags the gallery describer wrote.
func (s *sample) setTags(raw string) {
	if json.Unmarshal([]byte(raw), &s.tagList) == nil {
		s.tags = strings.Join(s.tagList, " ")
	}
}

// excluded reports whether a sample names a word or tag the person never wants, or had anything
// else they never want.
func (s sample) excluded(p preferences.Preferences, f taste.Facts) bool {
	text := s.prompt + " " + s.title + " " + s.tags + " " + s.caption
	values := s.values(f)
	return slices.ContainsFunc(p.Dislikes.Refs, func(r taste.Ref) bool {
		return r.Never && (r.Kind == "words" && taste.Mentions(text, r.ID) || taste.HasFold(values[r.Kind], r.ID))
	})
}

// values lists what a sample had of each reference kind but words: its model and that model's
// family, its LoRAs and their roles, its shape, resolution, traits and tags.
func (s sample) values(f taste.Facts) map[string][]string {
	out := map[string][]string{"loras": s.loras, "roles": f.Roles(s.loras), "tags": s.tagList}
	if s.model != "" {
		out["models"] = []string{s.model}
	}
	if family := f.Family(s.model); family != "" {
		out["families"] = []string{family}
	}
	if s.shape != "" {
		out["shapes"] = []string{s.shape}
	}
	if s.resolution != "" {
		out["resolutions"] = []string{s.resolution}
	}
	if s.model != "" {
		out["traits"] = f.ResultTraits(s.model, s.loras)
	}
	return out
}

type sample struct {
	id                         int64
	prompt, title, model, tags string
	kind, path, shape, caption string
	origin                     string
	resolution                 string
	tagList, loras             []string
	weight                     float64
	// made is an unrated result the person made, rather than one they rated.
	made bool
}

// VerdictTeaches excludes media whose latest verdict was recorded with Taste off (such as a Dream
// like while Dream taste is off or in a local-taste project).
const VerdictTeaches = "coalesce((SELECT teaches FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1), 1) != 0"
