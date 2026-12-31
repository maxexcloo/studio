package writer

import (
	"context"
	"database/sql"
	"log/slog"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// besideIdeas is how many of Dream's latest ideas new ones are kept apart from.
const besideIdeas = 20

// compiler comes up with ideas with Dream's own writer, in turn with other work in the background.
func (s *Service) compiler(a accounts.Account, models []radiance.Model) ideas.Compiler {
	return s.Compiler(func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.WriterReply(ctx, a, models, messages)
	}, true)
}

// ideasBrief starts a brief for ideas with what Studio knows of the account, kept apart from the ideas
// Dream lately had, made or waiting, and free of never.
func (s *Service) ideasBrief(ctx context.Context, a accounts.Account, kind string, never []string) (ideas.Brief, error) {
	b, err := s.IdeasBrief(ctx, a, "dream", kind)
	if err != nil {
		return b, err
	}
	b.Unwanted = func(text string) string { return taste.Unwanted(text, never) }
	return b, s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		b.Beside, err = core.Column(ctx, tx, `SELECT e.value->>'prompt' FROM dream_cards c,json_each(c.inputs,'$.ideas') e
			WHERE c.account_id=? AND c.kind=? AND c.status!='withdrawn' AND e.value->>'prompt'!='' ORDER BY c.id DESC LIMIT ?`, a.ID, kind, besideIdeas)
		return err
	})
}

// Moments are n ideas that make a saved prompt anew, by goal.
func (s *Service) Moments(ctx context.Context, a accounts.Account, models []radiance.Model, w Writing, goal string, n int) ([]provenance.PromptStep, error) {
	b, err := s.ideasBrief(ctx, a, w.Kind, w.Excluded)
	if err != nil {
		return nil, err
	}
	b.Model, b.Goal, b.Source, b.Context = w.Model, goal+w.Project.Within(), w.Source, w.Context
	if err := s.sounds(ctx, models, &b); err != nil {
		return nil, err
	}
	return s.choose(ctx, a, models, b, n)
}

// sounds tells ideas for a clip whether someone may speak in it (motion.Sound).
func (s *Service) sounds(ctx context.Context, models []radiance.Model, b *ideas.Brief) error {
	if b.Kind != "video" {
		return nil
	}
	audio, err := s.hasSound(ctx, models, b.Model)
	b.Goal += " " + motion.Sound(audio)
	return err
}

// hasSound reports whether a model, local or cloud, makes sound with its clips.
func (s *Service) hasSound(ctx context.Context, models []radiance.Model, model string) (bool, error) {
	card, _, err := modelrecords.Generation(ctx, s.Store, s.Cloud, models, model)
	return card.Audio, err
}

// choose is n ideas for a brief as steps of Prompt History, failing where fewer could be used.
func (s *Service) choose(ctx context.Context, a accounts.Account, models []radiance.Model, b ideas.Brief, n int) ([]provenance.PromptStep, error) {
	return s.chooseBy(ctx, s.compiler(a, models), b, n)
}

func (s *Service) chooseBy(ctx context.Context, c ideas.Compiler, b ideas.Brief, n int) ([]provenance.PromptStep, error) {
	plan, err := c.Choose(ctx, b, n)
	if err != nil {
		return nil, err
	}
	if len(plan.Ideas) < n {
		slog.Warn("Dream's writer named too few usable ideas", "wanted", n, "usable", len(plan.Ideas))
		return nil, asking.ErrUnusable
	}
	steps := make([]provenance.PromptStep, n)
	for i := range steps {
		steps[i] = plan.Step(i)
	}
	return steps, nil
}
