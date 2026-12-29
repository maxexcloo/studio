package dream

import (
	"context"
	"database/sql"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// besideIdeas is how many of Dream's latest ideas new ones are kept apart from.
const besideIdeas = 20

// What a card made from liked work asks its ideas for: fresh for a revisit or a new variation, outing
// for a series, whose pictures follow one another. The change each picture's prompt then gets keeps the
// same, and moves it to its idea.
const (
	freshGoal = "Each idea is a new picture of the subject of the prompt to vary: keep who or what it shows, their look, and its medium and style, and catch another moment, in the same place or anywhere they would really be, with its own action, light and framing."
	freshLead = "Keep the subject, their look, and the medium and style, and show them in this moment instead, with the place, light and framing it calls for: "

	outingGoal = "The ideas are the moments of one outing of the character the prompt to vary shows, in time order: the same person in the same clothes, from its start to its end, each at a place and time of its own that follows from the one before, and each telling as a picture alone. Name every place and time of day."
	outingLead = "Replace the whole setting, background, light and action with this moment, keep the same character with their look and clothing, and show one single scene: "
)

// compiler comes up with ideas with Dream's own writer, in turn with other work in the background.
func (s *service) compiler(a store.Account, models []radiance.Model) ideas.Compiler {
	return s.Compiler(func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.writerReply(ctx, a, models, messages)
	}, true)
}

// ideasBrief starts a brief for ideas with what Studio knows of the account, kept apart from the ideas
// Dream lately had, made or waiting, and free of never.
func (s *service) ideasBrief(ctx context.Context, a store.Account, kind string, never []string) (ideas.Brief, error) {
	b, err := s.IdeasBrief(ctx, a, "dream", kind)
	if err != nil {
		return b, err
	}
	b.Unwanted = func(text string) string { return taste.Unwanted(text, never) }
	return b, s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		b.Beside, err = column(ctx, tx, `SELECT e.value->>'prompt' FROM dream_cards c,json_each(c.inputs,'$.ideas') e
			WHERE c.account_id=? AND c.kind=? AND c.status!='withdrawn' AND e.value->>'prompt'!='' ORDER BY c.id DESC LIMIT ?`, a.ID, kind, besideIdeas)
		return err
	})
}

// moments are n ideas that make a liked prompt anew, by goal and within its project's brief.
func (s *service) moments(ctx context.Context, a store.Account, models []radiance.Model, w writing, goal string, n int) ([]store.PromptStep, error) {
	b, err := s.ideasBrief(ctx, a, w.kind, w.excluded)
	if err != nil {
		return nil, err
	}
	b.Model, b.Goal, b.Source, b.Context = w.model, goal+w.project.within(), w.source, w.context
	return s.choose(ctx, a, models, b, n)
}

// choose is n ideas for a brief as steps of Prompt History, failing where fewer could be used.
func (s *service) choose(ctx context.Context, a store.Account, models []radiance.Model, b ideas.Brief, n int) ([]store.PromptStep, error) {
	plan, err := s.compiler(a, models).Choose(ctx, b, n)
	if err != nil {
		return nil, err
	}
	if len(plan.Ideas) < n {
		slog.Warn("Dream's writer named too few usable ideas", "wanted", n, "usable", len(plan.Ideas))
		return nil, radiance.ErrUnusable
	}
	steps := make([]store.PromptStep, n)
	for i := range steps {
		steps[i] = plan.Step(i)
	}
	return steps, nil
}

// context is the project's brief as a clip's motion writer reads it, or "" without a project.
func (p *project) context() string {
	if p == nil {
		return ""
	}
	return strings.Join(append([]string{"Dream project (" + p.Name + "):"}, p.Brief.lines()...), "\n")
}

// within holds a change to the project's brief, or is "" without a project.
func (p *project) within() string {
	if p == nil {
		return ""
	}
	return " Stay within its project's brief, keeping any place or activity it names instead: " + radiance.Line(strings.Join(p.Brief.lines(), " "), 1000)
}
