package assistant

import (
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
)

// specificChanges grounds suggested changes in the picture.
const specificChanges = `Ground every suggestion in what is depicted here and any context below. Make each change clearly visible at a glance in concrete visual nouns—never minor polish or vague mood words—and have each change something different in kind, not only in detail: ideas anyone would be given for any picture are the ones to leave out. Studio shows the person the four that differ most.`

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
		step = NextStep{Label: MenuText(step.Label, 40), Brief: MenuText(step.Brief, 34), Request: MenuText(step.Request, 500)}
		if step.Request == "" || unwanted(step.Request) != "" {
			return step, ""
		}
		return step, prompts.MenuKey(step.Label)
	})
}

// MenuText is a reply's text on one line, trimmed cleanly to at most limit runes.
func MenuText(text string, limit int) string {
	line := []rune(strings.Join(strings.Fields(text), " "))
	if len(line) <= limit {
		return string(line)
	}
	cut := string(line[:limit])
	if i := strings.LastIndex(cut, " "); i >= limit/2 {
		return strings.TrimRight(cut[:i], " ,;:-")
	}
	return cut
}
