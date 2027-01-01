package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"

	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

var ErrGeneration = errors.New("Choose a generation model that supports this action")

// askChange gathers what a change's writer should know, and reads its reply as the settings the model takes.
func (s *Service) askChange(ctx context.Context, a accounts.Account, input Input, models []radiance.Model, capabilities capability.Set) (Draft, error) {
	offered := []rewriting.Action{rewriting.ActionEdit, rewriting.ActionRecreate, rewriting.ActionAnimate}
	// A video model edits only where it takes a clip to change.
	if capabilities.Kind == "video" && capabilities.VideoClips == 0 {
		offered = offered[1:]
	}
	if input.Mode != "" {
		if !slices.Contains(offered, input.Mode) {
			return Draft{}, plugin.ErrToolArguments
		}
		offered = []rewriting.Action{input.Mode}
	}
	// The writer rewrites the prompt it is shown, so the prompt joins the settings unless they hold one.
	settings := map[string]json.RawMessage{}
	if input.Prompt != "" {
		settings["prompt"], _ = json.Marshal(input.Prompt)
	}
	maps.Copy(settings, input.Settings)
	current, _ := json.Marshal(settings)
	if len(current) > 32768 {
		return Draft{}, plugin.ErrToolArguments
	}
	editing, open := input.Mode == rewriting.ActionEdit, input.template.Open
	change := rewriting.Change{Model: input.GenerationModel, Kind: capabilities.Kind, Takes: capabilities.Describe(), Offered: offered,
		Prompt: input.Prompt, Settings: current, Request: input.Change, Open: open}
	// The change is the person's: their words, or the template they picked, but for what it draws.
	own := []string{input.Prompt, input.Context, input.Change}
	if input.template.ID != "" {
		own[2] = input.template.Instruction
	}
	if open {
		// Its words name nothing the person asked for, so Never keeps covering them.
		own[2] = ""
	}
	change.Context = s.sourceContext(ctx, a.ID, input)
	if input.MediaID > 0 {
		if item, err := s.Store.Items.Media(ctx, a.ID, input.MediaID); err == nil {
			change.NewForm = item.Model != "" && !slices.Equal(radiance.Kin(models, item.Model), radiance.Kin(models, input.GenerationModel))
			if change.FromEdit = item.Action == string(rewriting.ActionEdit); change.FromEdit && !editing {
				if item.ParentID != nil {
					if parent, err := s.Store.Items.Media(ctx, a.ID, *item.ParentID); err == nil && parent.Prompt != "" {
						change.Context = strings.TrimSpace(change.Context + "\nPrompt of the picture before the edit: " + parent.Prompt)
						own = append(own, parent.Prompt)
					}
				}
				if item.Caption != "" {
					change.Context = strings.TrimSpace(change.Context + "\nWhat the finished picture shows: " + item.Caption)
					own = append(own, item.Caption)
				}
			}
			if open {
				if item.Caption != "" && !slices.Contains(own, item.Caption) {
					change.Context = strings.TrimSpace(change.Context + "\nWhat the picture shows: " + item.Caption)
					own = append(own, item.Caption)
				}
				if input.LoRAs == nil && item.Model == input.GenerationModel {
					for _, l := range item.Settings.LoRAs {
						input.LoRAs = append(input.LoRAs, l.Name)
					}
				}
			}
			change.Images = s.pictureFor(ctx, a, input.Model, item)
		}
	}
	var err error
	if open {
		if len(change.Images) == 0 && len(input.ReferenceIDs) > 0 {
			if writer, err := s.Texts().Model(ctx, a, input.Model); err == nil && writer.Capabilities.ImageInput {
				if change.Images, err = s.ImageURLs(ctx, a.ID, input.references()); err != nil {
					return Draft{}, err
				}
			}
		}
		if change.LoRAs, err = libraryloras.About(ctx, s.Store, a, input.LoRAs); err != nil {
			return Draft{}, err
		}
	}
	if input.template.Fresh {
		if change.Recent, err = s.recentChanges(ctx, a.ID, capabilities.Kind, input.MediaID, input.Prompt); err != nil {
			return Draft{}, err
		}
	}
	if open {
		change.Steering, change.Unwanted, err = s.Writing(ctx, a.ID, "writing", own...)
	} else {
		change.Steering, change.Unwanted, err = s.changing(ctx, a.ID, own...)
	}
	if err != nil {
		return Draft{}, err
	}
	// The composer's own change may take either form, so its writer isn't told of one.
	run := target.GuideRun{}
	if input.Mode != "" {
		run = s.changeRun(ctx, a, input, capabilities.Kind)
	}
	if change.About, err = s.aboutModel(ctx, a, models, input.GenerationModel, run); err != nil {
		return Draft{}, err
	}
	draft := Draft{Summary: input.picked}
	if input.Mode == rewriting.ActionRecreate {
		var set provenance.Settings
		set, change.Shape = input.template.Shape(capabilities, s.Queue.ProviderOf(capabilities.Kind, input.GenerationModel))
		draft.Size, draft.Aspect = set.Size, set.Aspect
	}
	changed, err := s.rewriter(a, input.Model).Change(ctx, change)
	if err != nil {
		return Draft{}, err
	}
	draft.by = changed.By
	if changed.Vary {
		input.Context = change.Context
		written, err := s.vary(ctx, a, input, models, capabilities, change.Images)
		if err != nil {
			return Draft{}, err
		}
		draft.Variations, draft.VariationSteps, draft.by = written.Variations, written.VariationSteps, written.by
	}
	draft.Action = changed.Action
	draft.Patch, draft.Ignored = capabilities.Patch(changed.Patch)
	// The browser reads the seed as it does a job's.
	var seed provenance.Seed
	if json.Unmarshal(draft.Patch["seed"], &seed) == nil {
		draft.Patch["seed"], _ = json.Marshal(seed)
	}
	return draft, nil
}

// changeRun is the run a changed or varied prompt is for. A clip made again opens and ends on the pictures it did.
// Of a clip edited in place it says nothing, as a guide may hold that among its rules for videos or for edits.
func (s *Service) changeRun(ctx context.Context, a accounts.Account, input Input, kind string) target.GuideRun {
	switch {
	case input.Mode == rewriting.ActionEdit && kind == "image":
		return target.GuideRun{Kind: "edit"}
	case input.Mode == rewriting.ActionEdit:
		return target.GuideRun{}
	case input.Mode == rewriting.ActionAnimate && kind == "video":
		return target.GuideRun{Kind: kind, Opens: true}
	}
	if id := cmp.Or(input.MediaID, input.SourceID); id > 0 && kind == "video" {
		if item, err := s.Store.Items.Media(ctx, a.ID, id); err == nil && item.Kind == kind {
			return clipRun(item)
		}
	}
	return input.run(kind)
}

// clipRun is the run that made a clip, by the pictures it was given.
func clipRun(item items.Media) target.GuideRun {
	run := target.GuideRun{Kind: "video"}
	for _, ref := range item.Settings.References {
		run.Opens, run.Ends = run.Opens || ref.Role == "start", run.Ends || ref.Role == "end"
	}
	return run
}

// pictureFor is an image for the text model id to see, none where it reads no images.
func (s *Service) pictureFor(ctx context.Context, a accounts.Account, id string, item items.Media) []string {
	if item.Kind != "image" || s.Media == nil {
		return nil
	}
	if m, err := s.Texts().Model(ctx, a, id); err != nil || !m.Capabilities.ImageInput {
		return nil
	}
	if image, err := s.Media.ThumbnailURL(item, 1<<20); err == nil && image != "" {
		return []string{image}
	}
	return nil
}

// pictureOf is pictureFor an item by its ID, none for 0 or an item purged since.
func (s *Service) pictureOf(ctx context.Context, a accounts.Account, id string, media int64) []string {
	if media == 0 {
		return nil
	}
	item, err := s.Store.Items.Media(ctx, a.ID, media)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			slog.Warn("A writer could not read the picture it writes from", "media", media, "error", err)
		}
		return nil
	}
	return s.pictureFor(ctx, a, id, item)
}

// pickChange has the writer choose Pick for Me's template for the picture a change is to.
func (s *Service) pickChange(ctx context.Context, a accounts.Account, input Input, pick templates.Template) (templates.Template, error) {
	if _, err := s.Texts().Ready(ctx, a, input.Model); err != nil {
		return pick, err
	}
	item := items.Media{Prompt: input.Prompt}
	var images []string
	if input.MediaID > 0 {
		var err error
		if item, err = s.Store.Items.Media(ctx, a.ID, input.MediaID); err != nil {
			return pick, err
		}
		images = s.pictureFor(ctx, a, input.Model, item)
	} else if m, err := s.Texts().Model(ctx, a, input.Model); err == nil && m.Capabilities.ImageInput {
		if images, err = s.ImageURLs(ctx, a.ID, input.ReferenceIDs[:min(capability.MaxReferences, len(input.ReferenceIDs))]); err != nil {
			return pick, err
		}
	}
	choice, err := pick.Choice(ctx, s.Store, a, string(input.Mode), Seeded())
	if err != nil {
		return pick, err
	}
	return s.pick(ctx, a, input.Model, choice, item, s.sourceContext(ctx, a.ID, input), images)
}

// pick makes a Pick for Me choice for an item, by what it shows, the person's direction and their taste.
func (s *Service) pick(ctx context.Context, a accounts.Account, model string, choice templates.Choice, item items.Media, direction string, images []string) (templates.Template, error) {
	steering, unwanted, err := s.Writing(ctx, a.ID, "suggestions", item.Prompt, direction)
	if err != nil {
		return templates.Template{}, err
	}
	// What is chosen then counts as the person's own words, so nothing Taste rules out is offered.
	choice.Among = slices.DeleteFunc(slices.Clone(choice.Among), func(t templates.Template) bool { return unwanted(t.Name+"\n"+t.Instruction) != "" })
	shown := prompts.Lines("What it shows: "+cmp.Or(prompts.MenuText(item.Caption, 600), "(not described)"), "Its prompt: "+cmp.Or(prompts.MenuText(item.Prompt, 2000), "(none recorded)"), strings.TrimSpace(direction), strings.TrimSpace(steering))
	return choice.Make(ctx, shown, images, s.Texts().Asking(ctx, a, model))
}

// style finds a built-in style, or a Library one when Library is enabled.
func (s *Service) style(ctx context.Context, a accounts.Account, kind, id string) (templates.Template, error) {
	return templates.Find(ctx, s.Store, a, kind, id)
}
