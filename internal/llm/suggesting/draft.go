package suggesting

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// projectTasks are what the writer of each of a project's words is asked for.
var projectTasks = map[string]string{
	"brief": prompts.Lines("Write a short project brief for a visual series with a goal, an art direction and three ideas that belong together.",
		prompts.JSON(`{"text": "<the brief>"}`)),
	"style": prompts.Lines("Write the art direction for the supplied visual project in one or two sentences: medium, lighting, color and mood. Keep the intent of any current text.",
		prompts.JSON(`{"text": "<the art direction>"}`)),
	"avoid": prompts.Lines("List what the supplied visual project's results should avoid as a short comma-separated list of unwanted subjects, styles and defects, at most 30 words. Never list anything its brief asks for, and keep the entries of any current text.",
		prompts.JSON(`{"text": "<the list>"}`)),
	"name": prompts.Lines("Name the visual project the supplied brief describes in two to four words, in Title Case and Australian English spelling.",
		prompts.JSON(`{"text": "<the name>"}`)),
}

// changesTask asks for changes to a draft.
var changesTask = prompts.Lines(`Suggest twelve changes the person could apply to the supplied draft prompt; do not apply them. `+specificChanges+` Keep to what the draft settles and go furthest in what it leaves open.`,
	menuItems+" Each request is one sentence of 14 to 35 words saying what visibly changes.",
	prompts.JSON(`{"steps": [{"label": "<label>", "brief": "<short brief>", "request": "<the change>"}]}`))

// Draft is what a person is at work on, a prompt or a project's text, and what its writer should know.
type Draft struct {
	Text string
	// Kind is what the draft makes, "image" or "video", or "" where no model is chosen.
	Kind string
	// LoRAs are the draft's and References how many pictures it takes, of which Images are those the writer may see.
	LoRAs      []string
	References int
	Images     []string
	// Context is where the draft came from and the person's direction, and Steering what they like.
	Context, Steering string
	// Offered are the labels already shown, which a refresh moves away from.
	Offered []string
	// Unwanted says why words go against what the person never wants, or "".
	Unwanted func(string) string
}

// messages ask task of the draft's writer.
func (w Writer) messages(d Draft, task string) []radiance.ChatMessage {
	messages := prompts.Written(w.Account, task+prompts.Beside(d.LoRAs, d.References, d.Context)+d.Steering, d.Text)
	messages[1].Images = d.Images
	return messages
}

// Changes suggests changes to a draft prompt, from which a menu's are chosen (Differing).
func (w Writer) Changes(ctx context.Context, d Draft) (list []Step, by string, err error) {
	task := changesTask + prompts.Offered(d.Offered)
	if d.Kind != "" {
		task += "\n" + prompts.Output(d.Kind)
	}
	_, by, err = choosing.WriteAs(ctx, w.Texts, w.Account, w.Model, w.messages(d, task), func(reply *struct{ Steps []Step }) string {
		if list = steps(reply.Steps, d.Unwanted); len(list) == 0 {
			return "Your reply held no usable changes."
		}
		return ""
	})
	return list, by, err
}

// OfProject reports whether what is one of a project's words Project writes.
func OfProject(what string) bool { return projectTasks[what] != "" }

// Project writes one of a project's words: its brief, its style, what to avoid or its name.
func (w Writer) Project(ctx context.Context, what string, d Draft) (text, by string, err error) {
	reply, by, err := choosing.WriteAs(ctx, w.Texts, w.Account, w.Model, w.messages(d, projectTasks[what]), func(reply *struct{ Text string }) string {
		if strings.TrimSpace(reply.Text) == "" {
			return `Your reply had no "text".`
		}
		if what == "brief" || what == "style" {
			// Every picture of the project is written from these. A list of what to avoid is there to name it.
			return d.Unwanted(reply.Text)
		}
		return ""
	})
	if err != nil {
		return "", "", err
	}
	return strings.TrimSpace(reply.Text), by, nil
}
