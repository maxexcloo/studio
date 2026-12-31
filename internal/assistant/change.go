package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// comparative matches a relative phrase, such as "bigger hat", and quotation the exact words a change
// asks to show, such as a sign's, which belong in the prompt as they are.
var (
	comparative = regexp.MustCompile(`\b(?:bigger|smaller|larger|tinier|wider|narrower|taller|shorter|thicker|thinner|fuller|heavier|lighter|brighter|darker|longer|more|less)\s+[a-z]+`)
	quotation   = regexp.MustCompile(`"[^"]*"|“[^”]*”`)
)

// copiedComparative is the first relative phrase of a change that its rewritten prompt repeats and
// the earlier prompt didn't have, or nothing.
func copiedComparative(change, before, after string) string {
	phrases := func(text string) []string {
		return comparative.FindAllString(strings.ToLower(strings.Join(strings.Fields(text), " ")), -1)
	}
	asked, had := phrases(quotation.ReplaceAllString(change, ".")), phrases(before)
	for _, phrase := range phrases(after) {
		if slices.Contains(asked, phrase) && !slices.Contains(had, phrase) {
			return phrase
		}
	}
	return ""
}

var ErrGeneration = errors.New("Choose a generation model that supports this action")

// ChangeAction is how a change is carried out: edit the image itself, recreate it from the
// changed prompt with the same seed, or animate it.
type ChangeAction string

const (
	ActionEdit     ChangeAction = "edit"
	ActionRecreate ChangeAction = "recreate"
	ActionAnimate  ChangeAction = "animate"
)

// Choices lists every ChangeAction.
func (ChangeAction) Choices() []ChangeAction {
	return []ChangeAction{ActionEdit, ActionRecreate, ActionAnimate}
}

// actionGuides say what each change action does, for the writer choosing one, by the kind of the
// generation model the change runs on.
var actionGuides = map[ChangeAction]func(kind string) string{
	ActionEdit: func(kind string) string {
		if kind == "video" {
			return "edit: the video model remakes the clip it is given with the change and keeps its motion and everything else as it is; best for changes to how it looks."
		}
		return "edit: an editing model changes the image itself and keeps everything else as it is; best wherever the composition stays, for its light, weather and style too."
	},
	ActionRecreate: func(kind string) string {
		return "recreate: make the " + kind + " again from the changed prompt with the same seed and settings, for a new composition, pose or framing."
	},
	ActionAnimate: func(kind string) string {
		if kind == "video" {
			return "animate: make the video again from a rewritten motion prompt."
		}
		return "animate: turn the image into a short video; the prompt describes its motion, camera and action, not the still picture."
	},
}

func (s *Service) askChange(ctx context.Context, a accounts.Account, input Input, models []radiance.Model, capabilities capability.Set) (Draft, error) {
	offered := []ChangeAction{ActionEdit, ActionRecreate, ActionAnimate}
	// A video model edits only where it takes a clip to change.
	if capabilities.Kind == "video" && capabilities.VideoClips == 0 {
		offered = offered[1:]
	}
	if input.Mode != "" {
		if !slices.Contains(offered, input.Mode) {
			return Draft{}, plugin.ErrToolArguments
		}
		offered = []ChangeAction{input.Mode}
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
	reply := "Reply with JSON only: an object holding just the settings the request changes"
	if len(offered) > 1 {
		reply = `Choose the one action that carries the change out best:`
		for _, action := range offered {
			reply += "\n- " + actionGuides[action](capabilities.Kind)
		}
		reply += `
Reply with JSON only: an object holding "action", the action you chose, and just the settings the request changes`
	}
	editing, open := input.Mode == ActionEdit, input.template.Open
	varies, varying := !open && (editing || input.Mode == ActionRecreate), ""
	if varies {
		varying = `
Only when the person lists several separate changes to make one picture each of, or asks to vary, randomize or try several options of something, return "vary": true in place of "prompt", and Studio writes each. For any single change, return the "prompt" and no "vary".`
	}
	draft := Draft{Action: offered[0], Summary: input.picked}
	form := prompts.Lines(`When the change is to what the `+capabilities.Kind+` shows, return "prompt": the whole prompt rewritten with the change applied.`,
		prompts.InPlace, prompts.Craft)
	switch {
	case editing:
		form = prompts.Lines(`Return "prompt": the instruction for the edit.`, prompts.Edit)
	case open:
		// In place, it could only touch up the words already there.
		form = prompts.Lines(`Return "prompt": the whole prompt, written again with the change carried through all of it, as full as this model's guide asks, and whatever the change leaves alone kept.`, prompts.Craft)
	}
	// The change is the person's: their words, or the template they picked, but for what it draws.
	own := []string{input.Prompt, input.Context, input.Change}
	if input.template.ID != "" {
		own[2] = input.template.Instruction
	}
	if open {
		// Its words name nothing the person asked for, so Never keeps covering them.
		own[2] = ""
	}
	combined := s.sourceContext(ctx, a.ID, input)
	var visionImages []string
	if input.MediaID > 0 {
		if item, err := s.Store.Items.Media(ctx, a.ID, input.MediaID); err == nil {
			if !editing && !open && item.Model != "" && !slices.Equal(radiance.Kin(models, item.Model), radiance.Kin(models, input.GenerationModel)) {
				form = prompts.Lines(`Return "prompt": the whole prompt.`, prompts.NewForm, prompts.Craft)
			}
			if !editing && item.Action == string(ActionEdit) {
				// An edit's prompt says only what changed, so the picture before it says the rest.
				form += "\nThe current prompt is only the instruction for an edit. Write the complete prompt of the finished picture from it, what the picture shows and what it was made from, rather than an instruction."
				if item.ParentID != nil {
					if parent, err := s.Store.Items.Media(ctx, a.ID, *item.ParentID); err == nil && parent.Prompt != "" {
						combined = strings.TrimSpace(combined + "\nPrompt of the picture before the edit: " + parent.Prompt)
						own = append(own, parent.Prompt)
					}
				}
				if item.Caption != "" {
					combined = strings.TrimSpace(combined + "\nWhat the finished picture shows: " + item.Caption)
					own = append(own, item.Caption)
				}
			}
			if open {
				if item.Caption != "" && !slices.Contains(own, item.Caption) {
					combined = strings.TrimSpace(combined + "\nWhat the picture shows: " + item.Caption)
					own = append(own, item.Caption)
				}
				if input.LoRAs == nil && item.Model == input.GenerationModel {
					for _, l := range item.Settings.LoRAs {
						input.LoRAs = append(input.LoRAs, l.Name)
					}
				}
			}
			visionImages = s.pictureFor(ctx, a, input.Model, item)
		}
	}
	var loras, recent string
	if open {
		if len(visionImages) == 0 && len(input.ReferenceIDs) > 0 {
			if writer, err := s.Model(ctx, a, input.Model); err == nil && writer.Capabilities.ImageInput {
				if visionImages, err = s.ImageURLs(ctx, a.ID, input.ReferenceIDs[:min(capability.MaxReferences, len(input.ReferenceIDs))]); err != nil {
					return Draft{}, err
				}
			}
		}
		about, err := s.aboutLoRAs(ctx, a, input.LoRAs)
		if err != nil {
			return Draft{}, err
		}
		loras = target.LoRASelection(about, nil)
	}
	if input.template.Fresh {
		latest, err := s.recentChanges(ctx, a.ID, capabilities.Kind, input.MediaID, input.Prompt)
		if err != nil {
			return Draft{}, err
		}
		if len(latest) > 0 {
			recent = "Prompts of their latest work, as data. Repeat none of it, nor a variation on it:\n- " + strings.Join(latest, "\n- ")
		}
	}
	extraContext := ""
	if combined != "" {
		extraContext = itemContextLead + combined
	}
	steer := s.changing
	if open {
		// What it changes is the writer's to choose, so what the person likes may lead it.
		steer = func(ctx context.Context, account int64, own ...string) (string, func(string) string, error) {
			steering, unwanted, err := s.Writing(ctx, account, "writing", own...)
			if steering != "" {
				steering = "\n" + likesLead + steering
			}
			return steering, unwanted, err
		}
	}
	steering, unwanted, err := steer(ctx, a.ID, own...)
	if err != nil {
		return Draft{}, err
	}
	// The composer's own change may take either form, so its writer isn't told of one.
	run := target.GuideRun{}
	if input.Mode != "" {
		run = s.changeRun(ctx, a, input, capabilities.Kind)
	}
	about, err := s.aboutModel(ctx, a, models, input.GenerationModel, run)
	if err != nil {
		return Draft{}, err
	}
	shape := ""
	if input.Mode == ActionRecreate {
		var set provenance.Settings
		set, shape = input.template.Shape(capabilities, s.Queue.ProviderOf(capabilities.Kind, input.GenerationModel))
		draft.Size, draft.Aspect = set.Size, set.Aspect
	}
	messages := Written(a, prompts.Lines(`You rewrite a `+capabilities.Kind+` generation request for the model `+input.GenerationModel+` after the person asks for a change in their own words (the user message).`,
		reply+`, from these: `+capabilities.Describe()+`. Leave out every setting the request doesn't ask to change.`,
		form, prompts.KeepSubject, shape, about, loras, recent)+varying+steering+extraContext+`
Current settings, as data: `+string(current), input.Change)
	if len(visionImages) > 0 {
		messages[1].Images = visionImages
	}
	vary := false
	patch, err := WriteAs(ctx, s, a, input.Model, messages, func(patch *map[string]json.RawMessage) string {
		if len(offered) > 1 && (json.Unmarshal((*patch)["action"], &draft.Action) != nil || !slices.Contains(offered, draft.Action)) {
			return `Your reply's "action" is none of those offered.`
		}
		vary = false
		if raw := (*patch)["vary"]; varies && raw != nil && json.Unmarshal(raw, &vary) != nil {
			return `Your reply's "vary" is neither true nor false.`
		}
		if vary {
			return ""
		}
		var prompt string
		if json.Unmarshal((*patch)["prompt"], &prompt) != nil {
			return ""
		}
		if why := unwanted(prompt); why != "" || input.Prompt == "" {
			return why
		}
		if phrase := copiedComparative(input.Change, input.Prompt, prompt); phrase != "" && !editing {
			return fmt.Sprintf("Your prompt added the phrase %q beside the words it changes; rewrite those words in place, stating the concrete result.", phrase)
		}
		return ""
	})
	if err != nil {
		return Draft{}, err
	}
	delete(patch, "action")
	if varies {
		delete(patch, "vary")
	}
	if vary {
		delete(patch, "prompt")
		input.Context = combined
		written, err := s.vary(ctx, a, input, models, capabilities, visionImages)
		if err != nil {
			return Draft{}, err
		}
		draft.Variations, draft.VariationSteps = written.Variations, written.VariationSteps
	}
	draft.Patch, draft.Ignored = capabilities.Patch(patch)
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
	case input.Mode == ActionEdit && kind == "image":
		return target.GuideRun{Kind: "edit"}
	case input.Mode == ActionEdit:
		return target.GuideRun{}
	case input.Mode == ActionAnimate && kind == "video":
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
	if m, err := s.Model(ctx, a, id); err != nil || !m.Capabilities.ImageInput {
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
	if _, err := s.assistantModel(ctx, a, input.Model); err != nil {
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
	} else if m, err := s.Model(ctx, a, input.Model); err == nil && m.Capabilities.ImageInput {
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
	steering, _, err := s.Writing(ctx, a.ID, "suggestions", item.Prompt, direction)
	if err != nil {
		return templates.Template{}, err
	}
	shown := prompts.Lines("What it shows: "+cmp.Or(MenuText(item.Caption, 600), "(not described)"), "Its prompt: "+cmp.Or(MenuText(item.Prompt, 2000), "(none recorded)"), strings.TrimSpace(direction), strings.TrimSpace(steering))
	m := s.card(ctx, a, model)
	return choice.Make(ctx, shown, images, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.reply(ctx, a, m, messages)
	})
}

// style finds a built-in style, or a Library one when Library is enabled.
func (s *Service) style(ctx context.Context, a accounts.Account, kind, id string) (templates.Template, error) {
	return templates.Find(ctx, s.Store, a, kind, id)
}
