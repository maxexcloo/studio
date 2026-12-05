package taste

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// Inspiration lists the account's best-liked prompts for an area's writer, steered by its
// preferences: none while the area's taste is off, excluded subjects dropped, and its guidance
// carried on each prompt.
func Inspiration(ctx context.Context, db *store.Store, account int64, area string) ([]string, error) {
	s := service{Services: plugin.Services{Store: db}}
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
		lower := strings.ToLower(p)
		return liked[p] <= 0 || slices.ContainsFunc(steering.Exclusions, func(e string) bool {
			return strings.Contains(lower, strings.ToLower(e))
		})
	})
	slices.SortStableFunc(prompts, func(a, b string) int { return cmp.Compare(liked[b], liked[a]) })
	prompts = prompts[:min(12, len(prompts))]
	if steering.Guidance != "" {
		for i := range prompts {
			prompts[i] += "\n" + steering.Guidance
		}
	}
	return prompts, nil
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
