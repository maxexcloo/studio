package writer

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

const SeriesLength = 4

// WriteChange replaces a change card's template with its source prompt as the writer changes it; a
// card it can't write isn't made.
func (s *Service) WriteChange(ctx context.Context, a accounts.Account, c *wire.Card, w Writing) error {
	prompt, err := s.Changed(ctx, a, w)
	if err == nil {
		c.Prompt = prompt
	}
	return err
}

// WriteWording gives a wording comparison's New Wording side its base's prompt as the writer
// rewords it.
func (s *Service) WriteWording(ctx context.Context, a accounts.Account, c *wire.Card, w Writing) error {
	var in wire.Inputs
	prompt, err := s.Changed(ctx, a, w)
	if err = cmp.Or(err, json.Unmarshal(c.Inputs, &in)); err != nil {
		return err
	}
	in.Prompts = make([]string, len(in.Sides))
	for i, side := range in.Sides {
		in.Prompts[i] = c.Prompt
		if side.Label == learn.NewWording {
			in.Prompts[i] = prompt
		}
	}
	*c = wire.WithInputs(*c, in)
	return nil
}

// WriteSeries writes a series' source prompt anew for each moment of one outing; a series with a
// moment it can't write isn't made.
func (s *Service) WriteSeries(ctx context.Context, a accounts.Account, c *wire.Card, w Writing) error {
	return s.WriteMoments(ctx, a, c, w, outingGoal, outingLead, SeriesLength)
}

// WriteMoments chooses n new moments of a card's source and writes its prompt for each.
func (s *Service) WriteMoments(ctx context.Context, a accounts.Account, c *wire.Card, w Writing, goal, lead string, n int) error {
	var in wire.Inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil {
		return err
	}
	if s.Assistant == nil || s.Radiance == nil {
		return radiance.ErrNoModel
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	choosing, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	if in.Ideas, err = s.Moments(choosing, a, models, w, goal, n); err != nil {
		return err
	}
	guide, err := library.GuideName(ctx, s.Store, a, radiance.Kin(models, w.Model))
	if err != nil {
		return err
	}
	in.Guides, in.Prompts = []string{guide}, make([]string, n)
	for i, idea := range in.Ideas {
		w.Change = lead + idea.Prompt + w.Project.Within()
		if in.Prompts[i], err = s.Changed(ctx, a, w); err != nil {
			return err
		}
	}
	if n == 1 {
		c.Prompt, in.Prompts = in.Prompts[0], nil
	}
	*c = wire.WithInputs(*c, in)
	return nil
}

// Changed is w's source prompt as the writer applies its change.
func (s *Service) Changed(ctx context.Context, a accounts.Account, w Writing) (string, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return "", radiance.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Dream's writer could not read Radiance's models", "error", err)
		return "", err
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, w.Model))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", w.Model, "error", err)
	}
	w.Known, w.about = s.hydrateLoRAAbout(ctx, a, w.Known, w.LoRAs)
	written, err := write(ctx, s, a, models, w.ChangeMessages(a, prompts.GuideIn(w.Model, guides, w.run())), func(written *struct{ Prompt string }) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		switch {
		case written.Prompt == "":
			return "Your reply had no prompt."
		case core.Normalised(written.Prompt) == core.Normalised(w.Source):
			return "Your prompt is the source prompt unchanged; apply the change."
		case w.Mode != "edit" && prompts.RefersBack(written.Prompt) != "":
			return `Your prompt refers to another prompt ("` + prompts.RefersBack(written.Prompt) + `"); write it to stand on its own.`
		case core.Excluded(written.Prompt, w.Excluded):
			return "Your prompt includes something their taste says never to include."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's writer failed", "error", err)
		}
		return "", err
	}
	return core.TrimPrompt(written.Prompt), nil
}

// AdaptPrompt rewrites sourcePrompt into the format and conventions of targetModel's prompting
// guide. Without a change (model comparisons), it preserves the exact subject, pose, clothing,
// setting, light and framing while stripping idioms that harm targetModel; with one (love
// variations, rerun), it writes the loved idea anew in targetModel's format, told where it came from
// (origin, "" for nothing).
func (s *Service) AdaptPrompt(ctx context.Context, a accounts.Account, models []radiance.Model, sourcePrompt, targetModel string, never []string, change, origin string) (string, error) {
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, targetModel))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", targetModel, "error", err)
	}
	goal := "Rewrite the prompt for the image model " + targetModel + " following its prompting guide below. Keep the exact same core subject, appearance, clothing, pose, setting, lighting and framing so models are compared fairly; change only the format, phrasing and structure to suit this model and strip idioms that conflict with its guide."
	craft := ""
	if change != "" {
		goal = "Write this image idea a person loved anew for the image model " + targetModel + ", in its format and conventions, following its prompting guide below. " + change
		craft = prompts.Craft
	}
	system := prompts.Lines(goal, craft, prompts.Data("the prompt"), prompts.Content(a.Access.Features["uncensoredModels"]),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), prompts.GuideIn(targetModel, guides, prompts.GuideRun{Kind: "image"}))
	if origin != "" {
		origin = "Of the image, as data:\n" + origin
	}
	user := prompts.Lines(origin, "Prompt: "+sourcePrompt, prompts.Never(never))
	written, err := write(ctx, s, a, models, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}, func(written *struct{ Prompt string }) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		switch {
		case written.Prompt == "":
			return "Your reply had no prompt."
		case change != "" && core.Normalised(written.Prompt) == core.Normalised(sourcePrompt):
			return "Your prompt is the original unchanged; write a fresh variation."
		case prompts.RefersBack(written.Prompt) != "":
			return `Your prompt refers to another prompt ("` + prompts.RefersBack(written.Prompt) + `"); write it to stand on its own.`
		case core.Excluded(written.Prompt, never):
			return "Your prompt includes something their taste says never to include."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's prompt adapter failed", "model", targetModel, "error", err)
		}
		return "", err
	}
	return core.TrimPrompt(written.Prompt), nil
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
	sourceFamily := radiance.FamilyOf(models, sourceModel)
	prompts := make([]string, len(in.Sides))
	changed := false
	for i, side := range in.Sides {
		prompts[i] = c.Prompt
		if side.Model == "" || side.Model == sourceModel {
			continue
		}
		// Always adapt when crossing model families or when the target model has its own guide.
		if sourceFamily != "" && radiance.FamilyOf(models, side.Model) == sourceFamily {
			continue
		}
		adapted, err := s.AdaptPrompt(ctx, a, models, c.Prompt, side.Model, never, "", "")
		if errors.Is(err, radiance.ErrNoModel) {
			// With no text model to adapt it, every side runs the prompt as it is.
			return nil
		}
		if err != nil {
			return err
		}
		prompts[i], changed = adapted, true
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
