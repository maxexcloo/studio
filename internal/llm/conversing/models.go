package conversing

import (
	"strings"

	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/target"
)

// Start is the model a chat's images or videos start on where a call names none.
type Start struct {
	// Label is what runs on it, such as Images.
	Label, ID, Name string
	// Guides are its prompting guides, and Adapts says they aren't given, as Studio puts prompts in the model's form
	// as they run. Unknown says it couldn't be looked up whether it has one.
	Guides          []string
	Adapts, Unknown bool
	// Filming is a model that makes clips, whose movement Chat is told of whatever the chat is about, as it may
	// write one from words alone.
	Filming bool
}

// Starts names the models a chat's work starts on, with their prompting guides.
func Starts(models []Start) string {
	var out strings.Builder
	for _, m := range models {
		out.WriteString("\n" + m.Label + " run on " + m.Name + " (model ID " + m.ID + ") unless you name another model.")
		if m.Filming {
			out.WriteString(" " + motion.Alive)
		}
		switch {
		case m.Unknown:
			out.WriteString(" Its prompting guide can't be looked up now; where it has one, Studio adapts its prompts to it as they run.")
		case len(m.Guides) == 0:
		case m.Adapts:
			out.WriteString(" Studio adapts its prompts to its prompting guide as they run.")
		default:
			out.WriteString("\n" + target.Guide(m.ID, m.Guides))
		}
	}
	return out.String()
}
