package taste

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store"
)

// Inspiration lists the account's best-liked prompts for an area, steered by its preferences:
// none while the area's taste is off, and none naming a word or tag disliked as never. What they
// liked from anywhere else comes before what Dream made for them, so Dream builds on their choices
// rather than its own work, and a prompt weighs as its best result however many results share it.
// Likes and Dislikes text is for text writers (SteeringFor), never added to these prompts.
func Inspiration(ctx context.Context, db *store.Store, f taste.Facts, account int64, area string) ([]taste.Liked, error) {
	var on bool
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		on, err = Applies(ctx, tx, account, area)
		return err
	}); err != nil || !on {
		return nil, err
	}
	s := service{Store: db}
	samples, p, err := s.rated(ctx, account, inspirationReading)
	if err != nil {
		return nil, err
	}
	steer(samples, p, f)
	never, _ := p.Dislikes.Split()
	phrases := never.Phrases()
	// A prompt ranks by its best result, and is left out once its dislikes outweigh its likes.
	best, total := map[string]sample{}, map[string]float64{}
	var order []string
	for _, item := range samples {
		prompt := strings.TrimSpace(item.prompt)
		if prompt == "" {
			continue
		}
		held, found := best[prompt]
		if !found {
			order = append(order, prompt)
		}
		if !found || item.weight > held.weight {
			best[prompt] = item
		}
		total[prompt] += item.weight
	}
	order = slices.DeleteFunc(order, func(prompt string) bool {
		return total[prompt] <= 0 || slices.ContainsFunc(phrases, func(e string) bool { return taste.Mentions(prompt, e) })
	})
	slices.SortStableFunc(order, func(a, b string) int {
		x, y := best[a], best[b]
		if own := x.origin != "dream"; own != (y.origin != "dream") {
			if own {
				return -1
			}
			return 1
		}
		return cmp.Compare(y.weight, x.weight)
	})
	liked := make([]taste.Liked, len(order))
	for i, prompt := range order {
		item := best[prompt]
		liked[i] = taste.Liked{ID: item.id, Prompt: prompt, Caption: strings.TrimSpace(item.caption), Tags: item.tagList}
	}
	return liked, nil
}

// Applies reports whether an account's taste is on for an area, reading only its preferences.
func Applies(ctx context.Context, tx *sql.Tx, account int64, area string) (bool, error) {
	p, err := readPreferences(ctx, tx, account)
	return slices.Contains(p.Areas, area), err
}

// unrate takes back an account's ratings.
func unrate(ctx context.Context, tx *sql.Tx, account int64, ratings []int64, media ...int64) error {
	for _, id := range ratings {
		for _, item := range media {
			if _, err := tx.ExecContext(ctx, `DELETE FROM taste_choices WHERE media_id=? AND rating_id IN
				(SELECT id FROM taste_ratings WHERE id=? AND account_id=?)`, item, id, account); err != nil {
				return err
			}
		}
		if len(media) > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM taste_ratings WHERE id=? AND account_id=?", id, account); err != nil {
			return err
		}
	}
	return nil
}

// RecordDream records media Dream weighed as one rating, returning its ID.
func RecordDream(ctx context.Context, tx *sql.Tx, account int64, weights map[int64]float64) (int64, error) {
	var id int64
	if err := tx.QueryRowContext(ctx, "INSERT INTO taste_ratings(account_id,created_at) VALUES (?,?) RETURNING id",
		account, time.Now().UnixMilli()).Scan(&id); err != nil {
		return 0, err
	}
	for media, weight := range weights {
		_, err := tx.ExecContext(ctx, "INSERT INTO taste_choices VALUES (?,?,?)", id, media, weight)
		if err != nil {
			return 0, err
		}
	}
	return id, nil
}
