package taste

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func Inspiration(ctx context.Context, db *store.Store, account int64) ([]string, error) {
	s := service{Services: plugin.Services{Store: db}}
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
	prompts = slices.DeleteFunc(prompts, func(p string) bool { return liked[p] <= 0 })
	slices.SortStableFunc(prompts, func(a, b string) int {
		switch {
		case liked[a] > liked[b]:
			return -1
		case liked[a] < liked[b]:
			return 1
		default:
			return 0
		}
	})
	return prompts[:min(12, len(prompts))], nil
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
