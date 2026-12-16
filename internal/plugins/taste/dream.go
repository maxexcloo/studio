package taste

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// Inspiration lists the account's best-liked prompts for an area, steered by its preferences:
// none while the area's taste is off, and none naming a word or tag disliked as never. Likes and
// Dislikes text is for text writers (SteeringFor), never added to these prompts.
func Inspiration(ctx context.Context, db *store.Store, account int64, area string) ([]string, error) {
	s := service{Store: db}
	steering, err := s.steering(ctx, account, area)
	if err != nil || !steering.On {
		return nil, err
	}
	samples, err := s.training(ctx, account)
	if err != nil {
		return nil, err
	}
	liked := map[string]float64{}
	var prompts []string
	for _, item := range samples {
		if prompt := strings.TrimSpace(item.prompt); prompt != "" {
			if _, found := liked[prompt]; !found {
				prompts = append(prompts, prompt)
			}
			liked[prompt] += item.weight
		}
	}
	prompts = slices.DeleteFunc(prompts, func(p string) bool {
		return liked[p] <= 0 || slices.ContainsFunc(steering.Phrases(), func(e string) bool { return mentions(p, e) })
	})
	slices.SortStableFunc(prompts, func(a, b string) int { return cmp.Compare(liked[b], liked[a]) })
	return prompts[:min(12, len(prompts))], nil
}

// Applies reports whether an account's taste is on for an area, reading only its preferences.
func Applies(ctx context.Context, tx *sql.Tx, account int64, area string) (bool, error) {
	p, err := readPreferences(ctx, tx, account)
	return slices.Contains(p.Areas, area), err
}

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
