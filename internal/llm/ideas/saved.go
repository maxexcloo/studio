package ideas

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
)

const (
	savedRecreated = "Recreate it closely, written afresh in this model's own conventions."
	savedInspired  = "It only inspired the idea below: write that idea as a picture of its own, with the item's look and mood but never its people, pose or place."
	// SavedGoal is what is asked of an idea that only draws on an item they saved.
	SavedGoal = "Each idea is something new that whoever saved the item described would enjoy as much: keep what draws people to it, and change who is shown, what they do and where. Anyone shown is someone new, with a look of their own."
)

// Saved is an image the person saved online, to write a prompt from.
type Saved struct {
	// Item is all that is known of it, and Idea what it inspired, "" to write the item itself closely.
	Item, Idea string
	// Model is the image model the prompt is for, with its prompting guide and what the Library says it does best.
	Model, Guide, Strengths string
	Explicit                bool
	// Offered are LoRAs the writer may load up to two of, and Never what their taste never includes.
	Offered, Never []string
}

// SavedPrompt is a saved image's prompt, with the title and LoRAs its writer chose.
type SavedPrompt struct {
	Prompt string
	Title  string
	LoRAs  []string
	// By is the text model that wrote it.
	By string `json:"-"`
}

func (s Saved) messages() []radiance.ChatMessage {
	aim, idea := savedRecreated, ""
	if s.Idea != "" {
		aim = savedInspired
		idea = "Write the prompt of exactly this idea: " + s.Idea
	}
	shape := `{"prompt": "<the prompt>", "title": "<a title of two to five Title Case words>"`
	if len(s.Offered) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	system := prompts.Lines("A person saved an item they found online. You write a prompt from it for the image model "+s.Model+", following its prompting guide below. "+aim,
		prompts.Craft, prompts.Data("everything about the item"), prompts.Content(s.Explicit), prompts.AmericanEnglish,
		prompts.JSON(shape+"}"), target.Strengths(s.Model, s.Strengths), s.Guide)
	user := prompts.Lines("The item:\n"+s.Item, taste.Never(s.Never), target.LoRASelection(nil, s.Offered), idea)
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}
}

// Write writes the prompt.
func (s Saved) Write(ctx context.Context, ask Ask) (SavedPrompt, error) {
	saved, by, err := asking.Write(asking.WithJob(ctx, "dream"), s.messages(), ask, func(written *SavedPrompt) string {
		return Standing(&written.Prompt, s.Never)
	})
	saved.By = by
	return saved, err
}
