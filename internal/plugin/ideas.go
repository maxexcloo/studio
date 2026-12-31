package plugin

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/rand/v2"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/upkeep"
	"github.com/maxexcloo/studio/internal/wording"
)

// What a brief for ideas shows of the person's taste, drawn afresh each time so writers rotate through
// everything they like: SampledTaste liked words and tags, sampledLikes prompts or captions of work
// they liked and shownNotes of their latest notes.
const (
	SampledTaste = 12
	sampledLikes = 6
	drawnLikes   = 8 * sampledLikes
	shownNotes   = 5
)

// Compiler comes up with ideas and their prompts (package ideas) through ask, comparing them with the
// embedding model where one is set. Background work waits its turn for it, and where its time runs out
// first fails with ideas.ErrDeferred, whether or not the model had just been asked with what was left.
func (s Services) Compiler(ask ideas.Ask, background bool) ideas.Compiler {
	c := ideas.Compiler{Ask: ask, Memory: s.Ideas, Background: background}
	if s.Models.Embedding == "" || s.Radiance == nil {
		return c
	}
	c.Embedder = s.Models.Embedding
	c.Embed = func(ctx context.Context, texts []string) (vectors [][]float64, err error) {
		embed := func(ctx context.Context) (err error) {
			vectors, err = s.Radiance.Embed(ctx, c.Embedder, texts)
			return err
		}
		if background && s.Background != nil {
			if err = s.Background.Do(ctx, upkeep.Embedding, c.Embedder, embed); err != nil && (ctx.Err() != nil || errors.Is(err, upkeep.ErrNoGap)) {
				err = fmt.Errorf("%w: %w", ideas.ErrDeferred, err)
			}
			return vectors, err
		}
		err = embed(ctx)
		return vectors, err
	}
	return c
}

// IdeasBrief starts a brief for ideas with all that Studio knows of the account: a draw of its taste
// for an area and of the work it liked, its recent work and what its taste never includes, except in
// own, the words the person typed or the prompt being varied.
func (s Services) IdeasBrief(ctx context.Context, a accounts.Account, area, kind string, own ...string) (ideas.Brief, error) {
	b := ideas.Brief{Account: a.ID, Kind: kind, Explicit: a.Access.Features["uncensoredModels"]}
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if b.Recent, err = jobs.LatestPrompts(ctx, tx, a.ID, ""); err != nil || kind != "video" {
			return err
		}
		b.Clips, err = jobs.LatestPrompts(ctx, tx, a.ID, kind)
		return err
	}); err != nil || !s.On("taste") {
		return b, err
	}
	rng := rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	steering, err := s.Taste().Steering(ctx, a.ID, area)
	if err != nil {
		return b, err
	}
	steering = steering.Allowing(own...)
	never := steering.Phrases()
	b.Unwanted = func(text string) string { return taste.Unwanted(text, never) }
	b.Taste = steering.Sampled(rng, SampledTaste).Lines()
	if !steering.On {
		return b, nil
	}
	for _, t := range steering.Themes {
		b.Towards = append(b.Towards, t.Example)
	}
	for _, t := range steering.Away {
		b.Away = append(b.Away, t.Example)
	}
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		notes, err := s.Taste().Notes(ctx, tx, a.ID, shownNotes)
		for _, note := range notes {
			b.Taste = append(b.Taste, "Their note: "+note.Text)
		}
		return err
	}); err != nil {
		return b, err
	}
	facts, err := s.Taste().Facts(ctx)
	if err != nil {
		return b, err
	}
	liked, err := s.Taste().Inspiration(ctx, facts, a.ID, area)
	// Likes come in runs of near-copies, so a larger draw is thinned to those least alike.
	var drawn []string
	for _, item := range prompts.Sample(rng, liked, drawnLikes) {
		if text := cmp.Or(item.Caption, item.Prompt); text != "" {
			drawn = append(drawn, text)
		}
	}
	b.Likes = unlike(drawn, sampledLikes)
	return b, err
}

// unlike is up to n of texts, each after the first the least like those before it, in the order given
// where several are.
func unlike(texts []string, n int) []string {
	var out []string
	nearest := make([]float64, len(texts))
	for len(out) < min(n, len(texts)) {
		best := -1
		for i := range texts {
			if nearest[i] <= 1 && (best < 0 || nearest[i] < nearest[best]) {
				best = i
			}
		}
		out = append(out, texts[best])
		for i := range texts {
			nearest[i] = max(nearest[i], wording.Likeness(texts[i], texts[best], ""))
		}
		// Taken.
		nearest[best] = 2
	}
	return out
}
