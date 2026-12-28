package taste

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

// Inspiration lists the account's best-liked prompts for an area, steered by its preferences:
// none while the area's taste is off, and none naming a word or tag disliked as never. What they
// liked from anywhere else comes before what Dream made for them, so Dream builds on their choices
// rather than its own work, and a prompt weighs as its best result however many results share it.
// Likes and Dislikes text is for text writers (steering), never added to these prompts.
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
	best := slices.DeleteFunc(bestLiked(samples), func(item sample) bool {
		return slices.ContainsFunc(phrases, func(e string) bool { return taste.Mentions(item.prompt, e) })
	})
	slices.SortStableFunc(best, func(x, y sample) int {
		if own := x.origin != "dream"; own != (y.origin != "dream") {
			if own {
				return -1
			}
			return 1
		}
		return 0
	})
	liked := make([]taste.Liked, len(best))
	for i, item := range best {
		liked[i] = taste.Liked{ID: item.id, Prompt: item.prompt, Caption: strings.TrimSpace(item.caption), Tags: item.tagList}
	}
	return liked, nil
}

// bestLiked is each prompt's best result, best-liked first and as sampled among equals, leaving out
// a prompt whose dislikes outweigh its likes.
func bestLiked(samples []sample) []sample {
	at, total := map[string]int{}, map[string]float64{}
	var best []sample
	for _, item := range samples {
		if item.prompt = strings.TrimSpace(item.prompt); item.prompt == "" {
			continue
		}
		i, found := at[item.prompt]
		if !found {
			at[item.prompt] = len(best)
			best = append(best, item)
		} else if item.weight > best[i].weight {
			best[i] = item
		}
		total[item.prompt] += item.weight
	}
	best = slices.DeleteFunc(best, func(item sample) bool { return total[item.prompt] <= 0 })
	slices.SortStableFunc(best, func(x, y sample) int { return cmp.Compare(y.weight, x.weight) })
	return best
}

// examples picks up to n prompts to show a writer: the best liked first, then each time the one
// whose weight, times the share of its words no picked prompt has, is highest. One run or subject
// so can't fill the list while others are liked, and a prompt adding no word is never picked.
func examples(samples []sample, n int) []string {
	best := bestLiked(samples)
	texts, words := make([]string, len(best)), make([]int, len(best))
	for i, item := range best {
		texts[i] = h3.Descriptive(item.prompt)
		words[i] = prompts.Added(texts[i], "")
	}
	picked, shown := []string{}, ""
	for len(picked) < n {
		next, most := -1, 0.0
		for i, item := range best {
			// Best first, so no later one can score higher.
			if item.weight <= most {
				break
			}
			if words[i] == 0 {
				continue
			}
			if score := item.weight * float64(prompts.Added(texts[i], shown)) / float64(words[i]); score > most {
				next, most = i, score
			}
		}
		if next < 0 {
			break
		}
		picked = append(picked, best[next].prompt)
		shown += "\n" + texts[next]
	}
	return picked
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
