package writer

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Changed is w's source prompt as the writer applies its change.
func (s *Service) Changed(ctx context.Context, a accounts.Account, w Writing) (string, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return "", choosing.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Dream's writer could not read Radiance's models", "error", err)
		return "", err
	}
	guides, err := guides.Texts(ctx, s.Store, a, radiance.Kin(models, w.Model))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", w.Model, "error", err)
	}
	w.Known, w.about = s.hydrateLoRAAbout(ctx, a, w.Known, w.LoRAs)
	w.strengths = s.strengths(ctx, a, w.Model)
	written, _, err := w.Applied(a, target.GuideIn(w.Model, guides, w.run())).Write(ctx, s.Ask(a, models))
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's writer failed", "error", err)
		}
		return "", err
	}
	return core.TrimPrompt(written), nil
}

// AdaptPrompt rewrites sourcePrompt into the format and conventions of targetModel's prompting
// guide for a model comparison: it preserves the exact subject, pose, clothing, setting, light and
// framing while stripping idioms that harm targetModel. by is the text model that wrote it.
func (s *Service) AdaptPrompt(ctx context.Context, a accounts.Account, models []radiance.Model, sourcePrompt, targetModel string, never []string) (prompt, by string, err error) {
	guides, err := guides.Texts(ctx, s.Store, a, radiance.Kin(models, targetModel))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", targetModel, "error", err)
	}
	written, by, err := rewriting.Fitted{Prompt: sourcePrompt, Model: targetModel, Guide: target.GuideIn(targetModel, guides, target.GuideRun{Kind: "image"}),
		Never: never, Explicit: a.Access.Features["uncensoredModels"]}.Write(ctx, s.Ask(a, models))
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's prompt adapter failed", "model", targetModel, "error", err)
		}
		return "", "", err
	}
	return core.TrimPrompt(written), by, nil
}

// WriteComparisonPrompts adapts each non-source model side of a model comparison to that model's
// prompting guide, storing per-side prompts in inputs.Prompts.
func (s *Service) WriteComparisonPrompts(ctx context.Context, a accounts.Account, c *wire.Card, sourceModel string, never []string) error {
	if s.Assistant == nil || s.Radiance == nil {
		return nil
	}
	var in wire.Inputs
	if json.Unmarshal(c.Inputs, &in) != nil || len(in.Sides) < 2 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	sourceFamily := radiance.Kin(models, sourceModel)[0]
	prompts := make([]string, len(in.Sides))
	changed := false
	for i, side := range in.Sides {
		prompts[i] = c.Prompt
		if side.Model == "" || side.Model == sourceModel {
			continue
		}
		// A family shares its guide.
		if radiance.Kin(models, side.Model)[0] == sourceFamily {
			continue
		}
		adapted, by, err := s.AdaptPrompt(ctx, a, models, c.Prompt, side.Model, never)
		if errors.Is(err, choosing.ErrNoModel) {
			// With no text model to adapt it, every side runs the prompt as it is.
			return nil
		}
		if err != nil {
			return err
		}
		prompts[i], changed, c.By = adapted, true, by
	}
	if changed {
		in.Prompts = prompts
		*c = wire.WithInputs(*c, in)
	}
	return nil
}

// SavePending persists a pending card's updated prompt, inputs and reason, so retries keep its ideas and prompts.
func (s *Service) SavePending(ctx context.Context, account int64, c *wire.Card) error {
	if c.ID == 0 {
		return nil
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE dream_cards SET prompt=coalesce(nullif(?,''),prompt),inputs=?,reason=coalesce(nullif(?,''),reason) WHERE id=? AND account_id=? AND status='pending'`,
			c.Prompt, string(c.Inputs), c.Reason, c.ID, account)
		return err
	})
}
