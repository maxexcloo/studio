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

// Liked is one of an account's best-liked prompts, with the caption and tags of its result.
type Liked struct {
	Prompt, Caption string
	Tags            []string
}

// Inspiration lists the account's best-liked prompts for an area, steered by its preferences:
// none while the area's taste is off, and none naming a word or tag disliked as never. Likes and
// Dislikes text is for text writers (SteeringFor), never added to these prompts.
func Inspiration(ctx context.Context, db *store.Store, account int64, area string) ([]Liked, error) {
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
	steer(samples, p)
	never, _ := p.Dislikes.split()
	phrases := never.phrases()
	weight := map[string]float64{}
	var liked []Liked
	for _, item := range samples {
		if prompt := strings.TrimSpace(item.prompt); prompt != "" {
			if _, found := weight[prompt]; !found {
				liked = append(liked, Liked{Prompt: prompt, Caption: strings.TrimSpace(item.caption), Tags: item.tagList})
			}
			weight[prompt] += item.weight
		}
	}
	liked = slices.DeleteFunc(liked, func(l Liked) bool {
		return weight[l.Prompt] <= 0 || slices.ContainsFunc(phrases, func(e string) bool { return Mentions(l.Prompt, e) })
	})
	slices.SortStableFunc(liked, func(a, b Liked) int { return cmp.Compare(weight[b.Prompt], weight[a.Prompt]) })
	return liked, nil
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
