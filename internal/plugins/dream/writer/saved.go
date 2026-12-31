package writer

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

const (
	savedRecreated = "Recreate it closely: keep its kind of subject and their look, what they are doing, the setting, composition, light, medium and mood, written afresh in this model's own conventions."
	savedInspired  = "It only inspired the idea below: write that idea as a picture of its own, borrowing the medium, style and mood but never the original's people, pose or place."
	// savedGoal is what is asked of an idea that only draws on an item they saved.
	savedGoal = "Each idea is something new that whoever saved the item described would enjoy as much: keep what draws people to it, its kind of subject, medium, style and mood, and change who is shown, what they do and where. Anyone shown is someone new, with a look of their own."
)

// WriteSaved writes a saved image's prompt for w's model: the item itself (w.Source) closely, or,
// given an idea it inspired, that idea. The writer may load up to two of the LoRAs offered.
func (s *Service) WriteSaved(ctx context.Context, a accounts.Account, c *wire.Card, w Writing, idea string) error {
	if s.Assistant == nil || s.Radiance == nil {
		return radiance.ErrNoModel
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
	written, err := write(ctx, s, a, models, w.savedMessages(a, idea, prompts.GuideIn(w.Model, guides, w.run()), s.strengths(ctx, a, w.Model)), func(written *struct {
		Prompt string
		Title  string
		LoRAs  []string
	}) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		switch {
		case written.Prompt == "":
			return "Your reply had no prompt."
		case prompts.RefersBack(written.Prompt) != "":
			return `Your prompt refers to another prompt ("` + prompts.RefersBack(written.Prompt) + `"); write it to stand on its own.`
		case core.Excluded(written.Prompt, w.Excluded):
			return "Your prompt includes something their taste says never to include."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's writer failed on a saved item", "error", err)
		}
		return err
	}
	var in wire.Inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil {
		return err
	}
	c.Prompt = core.TrimPrompt(written.Prompt)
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

func (w Writing) savedMessages(a accounts.Account, idea, guide, strengths string) []radiance.ChatMessage {
	aim := savedRecreated
	if idea != "" {
		aim = savedInspired
		idea = "Write the prompt of exactly this idea: " + idea
	}
	shape := `{"prompt": "<the prompt>", "title": "<a title of two to five Title Case words>"`
	if len(w.Offered) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	system := prompts.Lines("A person saved an item they found online. You write a prompt from it for the image model "+w.Model+", following its prompting guide below. "+aim,
		prompts.Craft, prompts.Data("everything about the item"), prompts.Content(a.Access.Features["uncensoredModels"]), prompts.AmericanEnglish,
		prompts.JSON(shape+"}"), prompts.Strengths(w.Model, strengths), guide)
	user := prompts.Lines("The item:\n"+w.Source, prompts.Never(w.Excluded), prompts.LoRASelection(nil, described(learn.Names(w.Offered), w.about)), idea)
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}
}

// SavedIdea is an idea for something new that an item they saved (w.Source) inspires, as a step of
// Prompt History.
func (s *Service) SavedIdea(ctx context.Context, a accounts.Account, w Writing) (provenance.PromptStep, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return provenance.PromptStep{}, radiance.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return provenance.PromptStep{}, err
	}
	steps, err := s.Moments(ctx, a, models, w, savedGoal, 1)
	if err != nil {
		return provenance.PromptStep{}, err
	}
	return steps[0], nil
}
