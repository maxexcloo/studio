package assistant

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// DraftGuideTool drafts a prompting guide for a generation model that has none, as a Library
// guides record. It saves nothing: a guide shapes everyone's prompts, so a person approves it first.
func (s *Service) DraftGuideTool(ctx context.Context, a store.Account, body json.RawMessage) (any, error) {
	ctx = radiance.WithJob(ctx, "guide")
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
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return nil, err
	}
	capabilities, err := s.Generation(ctx, models, args.GenerationModel)
	if err != nil {
		return Refused(nil, err)
	}
	kin := radiance.Kin(models, args.GenerationModel)
	existing, err := library.GuideTexts(ctx, s.Store, a, kin)
	if err != nil {
		return nil, err
	}
	if len(existing) > 0 {
		return nil, plugin.ToolError{Message: "This model has a prompting guide: read guides " + kin[0] + " with library"}
	}
	writer, err := s.Writer(ctx, a, args.Model)
	if err != nil {
		return Refused(nil, err)
	}
	instruction := prompts.Lines("Draft a prompting guide for the "+capabilities.Kind+" generation model named below: direct rules a prompt writer follows so the model renders prompts well, covering structure, order, length, what to name and what to leave out, in at most 120 words. Follow the notes where they say how the model is prompted; without them keep to what holds for its family, and state nothing you can't support. Add a short comma-separated negative prompt only when the notes show the model takes one; otherwise leave it empty.",
		prompts.JSON(`{"text": "<the guide>", "negative": "<the negative prompt, or empty>"}`), prompts.Data("the notes"))
	text := "Model: " + args.GenerationModel + "\nFamily: " + kin[0] + "\nNotes: " + args.Notes
	draft, err := WriteAs(s.named(ctx, a, writer), s, a, writer, []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: text}}, func(reply *struct{ Text, Negative string }) string {
		if reply.Text = strings.TrimSpace(reply.Text); reply.Text == "" {
			return `Your reply had no "text".`
		}
		return ""
	})
	if err != nil {
		return Refused(nil, err)
	}
	return map[string]any{"kind": "guides", "id": kin[0], "name": radiance.ModelName(kin[0]),
		"data": map[string]string{"instruction": draft.Text, "negative": strings.TrimSpace(draft.Negative)},
		"note": "A draft: nothing is saved. Show it to the user; once they approve, an administrator saves it as this Library guides record."}, nil
}
