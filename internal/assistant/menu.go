package assistant

import (
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// specificChanges grounds suggested changes in the picture.
const specificChanges = `Each is grounded in what is depicted here, plain to see at a glance, and different in kind from the others; leave out what anyone would be given for any picture. Studio shows the person the four that differ most.`

// menuItems shapes the menus of suggestions and next steps.
var menuItems = prompts.Data("the supplied text") + " " + prompts.Menu

// maxBrief is the most characters the line under a suggestion's label takes.
const maxBrief = 34

// NextStep is a menu item naming a change; ask-change writes it when the person chooses it.
type NextStep struct {
	Label   string `json:"label"`
	Brief   string `json:"brief,omitempty"`
	Request string `json:"request"`
}

// words are all a menu item says, each part on a line of its own, for checking what it names.
func (n NextStep) words() string { return strings.Join([]string{n.Label, n.Brief, n.Request}, "\n") }

// menu keeps the items clean reads with a label, one per label, up to changesAsked.
func menu[T any](items []T, clean func(T) (T, string)) []T {
	kept, seen := []T{}, map[string]bool{}
	for _, item := range items {
		item, key := clean(item)
		if key != "" && !seen[key] && len(kept) < changesAsked {
			seen[key] = true
			kept = append(kept, item)
		}
	}
	return kept
}

// steps are a reply's usable changes, without those asking for what is unwanted.
func steps(items []NextStep, unwanted func(prompt string) string) []NextStep {
	return menu(items, func(step NextStep) (NextStep, string) {
		step = NextStep{Label: prompts.MenuText(step.Label, 40), Brief: prompts.MenuBrief(step.Brief, maxBrief), Request: prompts.MenuText(step.Request, 500)}
		if step.Request == "" || unwanted(step.words()) != "" {
			return step, ""
		}
		return step, prompts.MenuKey(step.Label)
	})
}
