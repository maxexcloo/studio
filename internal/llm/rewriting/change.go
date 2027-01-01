package rewriting

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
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

// Action is how a change is carried out: edit the image itself, recreate it from the
// changed prompt with the same seed, or animate it.
type Action string

const (
	ActionEdit     Action = "edit"
	ActionRecreate Action = "recreate"
	ActionAnimate  Action = "animate"
)

// Choices lists every Action.
func (Action) Choices() []Action {
	return []Action{ActionEdit, ActionRecreate, ActionAnimate}
}

// actionGuides say what each change action does, for the writer choosing one, by the kind of the
// generation model the change runs on.
var actionGuides = map[Action]func(kind string) string{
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

// Change is a change to a generation, in the person's words or a template's.
type Change struct {
	// Model is the generation model it runs on, of Kind, and Takes the settings a reply may give it.
	Model, Kind, Takes string
	// Offered are the actions the writer chooses from; one alone is the person's own choice.
	Offered []Action
	// Prompt is the generation's own, and Settings all it ran with, as data.
	Prompt   string
	Settings json.RawMessage
	Request  string
	// Open is a template that leaves what changes to the writer.
	Open bool
	// NewForm says the prompt was written for another model, and FromEdit that it is only an edit's instruction.
	NewForm, FromEdit bool
	// Context is where the generation came from, About what is known of its model, LoRAs of those it runs with,
	// Recent the person's latest prompts, to keep apart from, and Shape the one the template sets.
	Context, About, Shape string
	LoRAs, Recent         []string
	Images                []string
	// Steering is the person's taste, and Unwanted why a prompt goes against what Taste never includes, or "".
	Steering string
	Unwanted func(prompt string) string
}

// Changed is a change as its writer wrote it: the action it takes and the settings it changes, prompt and all.
type Changed struct {
	Action Action
	Patch  map[string]json.RawMessage
	// Vary asks for several prompts in the prompt's place.
	Vary bool
	// By is the text model that wrote it.
	By string
}

// Change writes c.
func (w Writer) Change(ctx context.Context, c Change) (Changed, error) {
	chosen := Action("")
	if len(c.Offered) == 1 {
		chosen = c.Offered[0]
	}
	reply := "Reply with JSON only: an object holding just the settings the request changes"
	if len(c.Offered) > 1 {
		reply = `Choose the one action that carries the change out best:`
		for _, action := range c.Offered {
			reply += "\n- " + actionGuides[action](c.Kind)
		}
		reply += `
Reply with JSON only: an object holding "action", the action you chose, and just the settings the request changes`
	}
	editing := chosen == ActionEdit
	varies, varying := !c.Open && (editing || chosen == ActionRecreate), ""
	if varies {
		varying = `
Only when the person lists several separate changes to make one picture each of, or asks to vary, randomize or try several options of something, return "vary": true in place of "prompt", and Studio writes each. For any single change, return the "prompt" and no "vary".`
	}
	form := prompts.Lines(`When the change is to what the `+c.Kind+` shows, return "prompt": the whole prompt rewritten with the change applied.`,
		prompts.InPlace, prompts.Craft)
	switch {
	case editing:
		form = prompts.Lines(`Return "prompt": the instruction for the edit.`, prompts.Edit)
	case c.Open:
		// In place, it could only touch up the words already there.
		form = prompts.Lines(`Return "prompt": the whole prompt, written again with the change carried through all of it, as full as this model's guide asks, and whatever the change leaves alone kept.`, prompts.Craft)
	case c.NewForm:
		form = prompts.Lines(`Return "prompt": the whole prompt.`, prompts.NewForm, prompts.Craft)
	}
	if c.FromEdit && !editing {
		// An edit's prompt says only what changed, so the picture before it says the rest.
		form += "\nThe current prompt is only the instruction for an edit. Write the complete prompt of the finished picture from it, what the picture shows and what it was made from, rather than an instruction."
	}
	var recent string
	if len(c.Recent) > 0 {
		recent = "Prompts of their latest work, as data. Repeat none of it, nor a variation on it:\n- " + strings.Join(c.Recent, "\n- ")
	}
	origin := ""
	if c.Context != "" {
		origin = prompts.ContextLead + c.Context
	}
	steering := c.Steering
	if c.Open && steering != "" {
		// What it changes is the writer's to choose, so what the person likes may lead it.
		steering = "\n" + taste.LikesLead + steering
	}
	messages := prompts.Written(w.Account, prompts.Lines(`You rewrite a `+c.Kind+` generation request for the model `+c.Model+` after the person asks for a change in their own words (the user message).`,
		reply+`, from these: `+c.Takes+`. Leave out every setting the request doesn't ask to change.`,
		form, prompts.KeepSubject, c.Shape, c.About, target.LoRASelection(c.LoRAs, nil), recent)+varying+steering+origin+`
Current settings, as data: `+string(c.Settings), c.Request)
	messages[1].Images = c.Images
	out := Changed{Action: c.Offered[0]}
	patch, by, err := written(ctx, w, messages, func(patch *map[string]json.RawMessage) string {
		if len(c.Offered) > 1 && (json.Unmarshal((*patch)["action"], &out.Action) != nil || !slices.Contains(c.Offered, out.Action)) {
			return `Your reply's "action" is none of those offered.`
		}
		out.Vary = false
		if raw := (*patch)["vary"]; varies && raw != nil && json.Unmarshal(raw, &out.Vary) != nil {
			return `Your reply's "vary" is neither true nor false.`
		}
		if out.Vary {
			return ""
		}
		var prompt string
		if json.Unmarshal((*patch)["prompt"], &prompt) != nil {
			return ""
		}
		if why := c.Unwanted(prompt); why != "" || c.Prompt == "" {
			return why
		}
		if phrase := copiedComparative(c.Request, c.Prompt, prompt); phrase != "" && !editing {
			return fmt.Sprintf("Your prompt added the phrase %q beside the words it changes; rewrite those words in place, stating the concrete result.", phrase)
		}
		return ""
	})
	if err != nil {
		return Changed{}, err
	}
	delete(patch, "action")
	if varies {
		delete(patch, "vary")
	}
	if out.Vary {
		delete(patch, "prompt")
	}
	out.Patch, out.By = patch, by
	return out, nil
}
