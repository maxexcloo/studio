package assistant

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// DraftGuideTool drafts a prompting guide for a generation model that has none, as a Library
// guides record. It saves nothing: a guide shapes everyone's prompts, so a person approves it first.
func (s *Service) DraftGuideTool(ctx context.Context, a accounts.Account, body json.RawMessage) (any, error) {
	ctx = asking.WithJob(ctx, "guide")
	var args struct {
		Model           string `json:"model"`
		GenerationModel string `json:"generation_model"`
		Notes           string `json:"notes"`
	}
	if err := plugin.Arguments(body, &args); err != nil {
		return nil, err
	}
	if args.GenerationModel == "" || len(args.Notes) > 12000 {
		return nil, plugin.ToolError{Message: "Name the generation model and keep the notes under 12,000 characters"}
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return nil, err
	}
	capabilities, err := s.Generation(ctx, models, args.GenerationModel)
	if err != nil {
		return Refused(nil, err)
	}
	kin := radiance.Kin(models, args.GenerationModel)
	// Whether it has one doesn't depend on whether a chat follows it.
	existing, err := guides.Texts(guides.Following(ctx, true), s.Store, a, kin)
	if err != nil {
		return nil, err
	}
	if len(existing) > 0 {
		return nil, plugin.ToolError{Message: "This model has a prompting guide: read guides " + kin[0] + " with library"}
	}
	writer, err := s.Texts().TextModel(ctx, a, args.Model)
	if err != nil {
		return Refused(nil, err)
	}
	instruction := prompts.Lines("Draft a prompting guide for the "+capabilities.Kind+" generation model named below: direct rules a prompt writer follows so the model renders prompts well, covering structure, order, length, what to name and what to leave out, in at most 120 words. Follow the notes where they say how the model is prompted; without them keep to what holds for its family, and state nothing you can't support. Add a short comma-separated negative prompt only when the notes show the model takes one; otherwise leave it empty.",
		prompts.JSON(`{"text": "<the guide>", "negative": "<the negative prompt, or empty>"}`), prompts.Data("the notes"))
	text := "Model: " + args.GenerationModel + "\nFamily: " + kin[0] + "\nNotes: " + args.Notes
	draft, err := choosing.WriteAs(s.Texts().Naming(ctx, a, writer), s.Texts(), a, writer, []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: text}}, func(reply *struct{ Text, Negative string }) string {
		if reply.Text = strings.TrimSpace(reply.Text); reply.Text == "" {
			return `Your reply had no "text".`
		}
		return ""
	})
	if err != nil {
		return Refused(nil, err)
	}
	return map[string]any{"kind": "guides", "id": kin[0], "name": modelnames.FromID(kin[0]),
		"data": map[string]string{"instruction": draft.Text, "negative": strings.TrimSpace(draft.Negative)},
		"note": "A draft: nothing is saved. Show it to the user; once they approve, an administrator saves it as this Library guides record."}, nil
}

// Guides are the instructions of a generation model's prompting guide, or else its family's.
func (s *Service) Guides(ctx context.Context, a accounts.Account, models []radiance.Model, model string) ([]string, error) {
	return guides.Texts(ctx, s.Store, a, radiance.Kin(models, model))
}

// aboutModel is what a prompt writer is told of the model it writes for, as the Library has it: what
// it does best and its prompting guide, for run.
func (s *Service) aboutModel(ctx context.Context, a accounts.Account, models []radiance.Model, model string, run target.GuideRun) (string, error) {
	if model == "" {
		return "", nil
	}
	guides, err := s.Guides(ctx, a, models, model)
	if err != nil {
		return "", err
	}
	strengths, err := modelrecords.Strengths(ctx, s.Store, a, model)
	return prompts.Lines(target.Strengths(model, strengths), target.GuideIn(model, guides, run)), err
}

// known is the catalogue for looking up guides, or nil where Radiance doesn't answer: a guide found
// by the model's own ID alone still serves.
func (s *Service) known(ctx context.Context, a accounts.Account) []radiance.Model {
	if s.Radiance == nil {
		return nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Studio could not look up a model's family for its prompting guide", "error", err)
	}
	return models
}
