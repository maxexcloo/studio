package seeing

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// Recreation is a prompt to write from a description of a picture or clip, for a model to make it again.
type Recreation struct {
	Description string
	// Clip says a clip was described, not a picture.
	Clip bool
	// Model makes the Kind "image" or "video"; About is what its writer is told of it.
	Model, Kind, About string
	// Seconds is how long its clip will be, 0 where that isn't known, and Audio says it makes sound.
	Seconds float64
	Audio   bool
	// Negative says it applies a negative prompt, and LoRAs are those that may be picked.
	Negative bool
	LoRAs    []LoRA
	// Steering is the person's taste, and Unwanted why a prompt goes against what Taste never includes, or "".
	Steering string
	Unwanted func(prompt string) string
}

// LoRA is one a recreation may use, and what it does.
type LoRA struct{ Name, Role string }

// Pick is a LoRA a writer picked, and how strongly to use it.
type Pick struct {
	Name     string
	Strength float64
}

// Recreated is the prompt written, with the negative prompt where the model applies one.
type Recreated struct {
	Prompt, Negative string
	LoRAs            []Pick
	// By is the text model that wrote it.
	By string
}

// Recreate writes the prompt, negative prompt and LoRAs that recreate a described image or video on a model, in the
// style its prompting guides ask for.
func (by Reader) Recreate(ctx context.Context, r Recreation) (Recreated, error) {
	ctx, done := asking.WithCall(asking.WithJob(ctx, "recreate"))
	defer done()
	// A negative prompt is written only for a model that applies one.
	fields := `"prompt": "<prompt>"`
	var parts []string
	switch {
	case r.Clip && r.Kind == "video":
		lead := `You write the prompt that recreates a video clip with the video model ` + r.Model + `, from a description of it (the user message, as data): all of what it says, in the form the model's prompting guide asks for where there is one, and nothing else. ` + prompts.Craft
		if r.Seconds > 0 {
			lead += fmt.Sprintf(" Pace the action for a %.0f-second clip.", r.Seconds)
		}
		if r.Audio {
			lead += " Include fitting diegetic ambient sound or brief spoken dialogue where natural."
		}
		parts = []string{lead}
	case r.Clip && r.Kind == "image":
		parts = []string{`You write the prompt that recreates the opening frame of a video clip as a still image with the image model ` + r.Model + `, from a description of the clip (the user message, as data), so the resulting image can then be animated into the video: all of what it says of the opening moment, as one sharp still frame, in the form the model's prompting guide asks for where there is one, and nothing that happens after it or that it doesn't say. ` + prompts.Craft}
	default:
		parts = []string{`You write the prompt that recreates a picture with the image model ` + r.Model + `, from a description of it (the user message, as data): all of what it says, in the form the model's prompting guide asks for where there is one, and nothing else. ` + prompts.Craft}
	}
	if r.Negative {
		parts = append(parts, "Also write a negative prompt: "+prompts.NegativeTraits+", never naming anything the "+r.Kind+" shows.")
		fields += `, "negative": "<negative prompt>"`
	}
	if len(r.LoRAs) > 0 {
		roles := make([]string, len(r.LoRAs))
		for i, lora := range r.LoRAs {
			roles[i] = lora.Name + " (" + lora.Role + ")"
		}
		list, _ := json.Marshal(roles)
		parts = append(parts, `From these LoRAs, each with its role, as data, pick at most three whose role clearly fits the `+r.Kind+`, at strengths from 0.6 to 1; none is fine: `+string(list))
		fields += `, "loras": [{"name": "<name>", "strength": 0.8}]`
	}
	parts = append(parts, prompts.JSON("{"+fields+"}"), r.About)
	instruction := prompts.Lines(parts...) + r.Steering
	type reply struct {
		Prompt, Negative string
		LoRAs            []Pick
	}
	check := func(parsed *reply) string {
		if parsed.Prompt = strings.TrimSpace(parsed.Prompt); parsed.Prompt == "" || len(parsed.Prompt) > 16384 {
			return `Your reply had no usable "prompt".`
		}
		return r.Unwanted(parsed.Prompt)
	}
	written, wrote, err := choosing.InOrder(ctx, by.Texts, by.Account, choosing.Request{Blind: prompts.Written(by.Account, instruction, r.Description)}, check)
	if err != nil {
		return Recreated{}, err
	}
	out := Recreated{Prompt: strings.TrimSpace(written.Prompt), LoRAs: written.LoRAs, By: wrote}
	if r.Negative {
		out.Negative = prompts.MenuText(written.Negative, 600)
	}
	return out, nil
}
