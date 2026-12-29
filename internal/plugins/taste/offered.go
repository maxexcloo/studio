package taste

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin/taste"
)

// offered is what Taste offers the rest of Studio (domains.Taste).
type offered struct{ s *service }

func (o offered) Broken(ctx context.Context, account int64, text string) (never, missing []string, err error) {
	return o.s.broken(ctx, account, text)
}

func (o offered) Steering(ctx context.Context, account int64, area string) (taste.Steering, error) {
	return o.s.steering(ctx, account, area)
}

func (offered) Applies(ctx context.Context, tx *sql.Tx, account int64, area string) (bool, error) {
	return Applies(ctx, tx, account, area)
}

func (o offered) Facts(ctx context.Context) (taste.Facts, error) { return ReadFacts(ctx, o.s.Services) }

func (o offered) Inspiration(ctx context.Context, f taste.Facts, account int64, area string) ([]taste.Liked, error) {
	return Inspiration(ctx, o.s.Store, f, account, area)
}

func (offered) Notes(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]taste.Note, error) {
	return Notes(ctx, tx, account, limit)
}

func (o offered) Heard(ctx context.Context, account int64, source, text string) (bool, error) {
	return Heard(ctx, o.s.Store, account, source, text)
}

func (offered) Judged(ctx context.Context, tx *sql.Tx, account int64, source, prompt string, liked bool) error {
	return RecordJudged(ctx, tx, account, source, prompt, liked)
}

func (offered) Unjudged(ctx context.Context, tx *sql.Tx, account int64, source string) error {
	return ForgetJudged(ctx, tx, account, source)
}

func (offered) Browsed(ctx context.Context, tx *sql.Tx, account int64, sites []string, limit int) ([]taste.Browsed, error) {
	return Browsed(ctx, tx, account, sites, limit)
}

func (offered) Rate(ctx context.Context, tx *sql.Tx, account int64, weights map[int64]float64) (int64, error) {
	return RecordDream(ctx, tx, account, weights)
}

func (offered) Unrate(ctx context.Context, tx *sql.Tx, account int64, ratings []int64, media ...int64) error {
	return unrate(ctx, tx, account, ratings, media...)
}

func (offered) Pass(ctx context.Context, tx *sql.Tx, account, card int64, media []int64) error {
	return RecordPass(ctx, tx, account, card, media)
}

func (offered) Unpass(ctx context.Context, tx *sql.Tx, account, card int64, except ...int64) error {
	return ForgetPass(ctx, tx, account, card, except...)
}
