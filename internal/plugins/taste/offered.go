package taste

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
)

// offered is what Taste offers the rest of Studio (domains.Taste).
type offered struct{ s *service }

func (o offered) Broken(ctx context.Context, account int64, text string) (never, missing []string, err error) {
	return o.s.learnt.Broken(ctx, account, text)
}

func (o offered) Steering(ctx context.Context, account int64, area string) (taste.Steering, error) {
	return o.s.learnt.Steering(ctx, account, area)
}

func (offered) Applies(ctx context.Context, tx *sql.Tx, account int64, area string) (bool, error) {
	return preferences.Applies(ctx, tx, account, area)
}

func (o offered) Facts(ctx context.Context) (taste.Facts, error) {
	return learnt.ReadFacts(ctx, o.s.deps)
}

func (o offered) Inspiration(ctx context.Context, f taste.Facts, account int64, area string) ([]taste.Liked, error) {
	return learnt.Inspiration(ctx, o.s.deps.Store, f, account, area)
}

func (offered) Notes(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]taste.Note, error) {
	return preferences.Notes(ctx, tx, account, limit)
}

func (o offered) Heard(ctx context.Context, account int64, source, text string) (bool, error) {
	return preferences.Heard(ctx, o.s.deps.Store, account, source, text)
}

func (offered) Judged(ctx context.Context, tx *sql.Tx, account int64, source, prompt string, liked bool) error {
	return preferences.RecordJudged(ctx, tx, account, source, prompt, liked)
}

func (offered) Unjudged(ctx context.Context, tx *sql.Tx, account int64, source string) error {
	return preferences.ForgetJudged(ctx, tx, account, source)
}

func (offered) Browsed(ctx context.Context, tx *sql.Tx, account int64, sites []string, limit int) ([]taste.Browsed, error) {
	return preferences.Browsed(ctx, tx, account, sites, limit)
}

func (offered) Rate(ctx context.Context, tx *sql.Tx, account int64, weights map[int64]float64) (int64, error) {
	return learnt.RecordDream(ctx, tx, account, weights)
}

func (offered) Unrate(ctx context.Context, tx *sql.Tx, account int64, ratings []int64, media ...int64) error {
	return learnt.Unrate(ctx, tx, account, ratings, media...)
}

func (offered) Pass(ctx context.Context, tx *sql.Tx, account, card int64, media []int64) error {
	return preferences.RecordPass(ctx, tx, account, card, media)
}

func (offered) Unpass(ctx context.Context, tx *sql.Tx, account, card int64, except ...int64) error {
	return preferences.ForgetPass(ctx, tx, account, card, except...)
}
