package assistant

import "github.com/maxexcloo/studio/internal/llm/prompts"

// specificChanges grounds suggested changes in the picture.
const specificChanges = `Each is grounded in what is depicted here, plain to see at a glance, and different in kind from the others; leave out what anyone would be given for any picture. Studio shows the person the four that differ most.`

// menuItems shapes the menus of suggestions and next steps.
var menuItems = prompts.Data("the supplied text") + " " + prompts.Menu

// NextStep is a menu item naming a change; ask-change writes it when the person chooses it.
type NextStep struct {
	Label   string `json:"label"`
	Brief   string `json:"brief,omitempty"`
	Request string `json:"request"`
}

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
		step = NextStep{Label: prompts.MenuText(step.Label, 40), Brief: prompts.MenuText(step.Brief, 34), Request: prompts.MenuText(step.Request, 500)}
		if step.Request == "" || unwanted(step.Request) != "" {
			return step, ""
		}
		return step, prompts.MenuKey(step.Label)
	})
}
