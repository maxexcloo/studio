package writer

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// WriteSaved writes a saved image's prompt for w's model: the item itself (w.Source) closely, or,
// given an idea it inspired, that idea. The writer may load up to two of the LoRAs offered.
func (s *Service) WriteSaved(ctx context.Context, a accounts.Account, c *wire.Card, w Writing, idea string) error {
	if s.Assistant == nil || s.Radiance == nil {
		return choosing.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	kin := radiance.Kin(models, w.Model)
	guides, err := libraryguides.Texts(ctx, s.Store, a, kin)
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", w.Model, "error", err)
	}
	named, err := libraryguides.Name(ctx, s.Store, a, kin)
	if err != nil {
		return err
	}
	w.Known, w.about = s.hydrateLoRAAbout(ctx, a, w.Known, learn.Names(w.Offered))
	written, err := ideas.Saved{Item: w.Source, Idea: idea, Model: w.Model, Guide: target.GuideIn(w.Model, guides, w.run()), Strengths: s.strengths(ctx, a, w.Model),
		Explicit: a.Access.Features["uncensoredModels"], Offered: described(learn.Names(w.Offered), w.about), Never: w.Excluded}.Write(ctx, s.Ask(a, models))
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's writer failed on a saved item", "error", err)
		}
		return err
	}
	var in wire.Inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil {
		return err
	}
	c.Prompt, c.By = core.TrimPrompt(written.Prompt), written.By
	in.Title, in.Guides = wording.Line(written.Title, 80), []string{named}
	if stack := chosen(w.Offered, w.Known, written.LoRAs, written.Prompt); len(stack) > 0 {
		if in.Params == nil {
			in.Params = map[string]any{}
		}
		in.Params["loras"] = stack
	}
	*c = wire.WithInputs(*c, in)
	return nil
}

// SavedIdea is an idea for something new that an item they saved (w.Source) inspires, as a step of
// Prompt History.
func (s *Service) SavedIdea(ctx context.Context, a accounts.Account, w Writing) (provenance.PromptStep, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return provenance.PromptStep{}, choosing.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return provenance.PromptStep{}, err
	}
	steps, err := s.Moments(ctx, a, models, w, ideas.SavedGoal, 1)
	if err != nil {
		return provenance.PromptStep{}, err
	}
	return steps[0], nil
}
