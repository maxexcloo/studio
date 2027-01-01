package suggesting

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// Shown caps a menu of changes to four high-signal options, chosen from the changesAsked its writer names.
const (
	Shown        = 4
	changesAsked = 3 * Shown
)

// specificChanges grounds suggested changes in the picture.
const specificChanges = `Each is grounded in what is depicted here, plain to see at a glance, and different in kind from the others; leave out what anyone would be given for any picture. Studio shows the person the four that differ most.`

// menuItems shapes the menus of suggestions and next steps.
var menuItems = prompts.Data("the supplied text") + " " + prompts.Menu

// Step is a menu item naming a change, which is written when the person chooses it.
type Step struct {
	Label   string `json:"label"`
	Brief   string `json:"brief,omitempty"`
	Request string `json:"request"`
}

// Words are all a menu item says, each part on a line of its own, for checking what it names.
func (s Step) Words() string { return strings.Join([]string{s.Label, s.Brief, s.Request}, "\n") }

// Brief is the line under a menu item's label, as menus show it.
func Brief(text string) string { return prompts.MenuBrief(text, 34) }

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
func steps(items []Step, unwanted func(prompt string) string) []Step {
	return menu(items, func(step Step) (Step, string) {
		step = Step{Label: prompts.MenuText(step.Label, 40), Brief: Brief(step.Brief), Request: prompts.MenuText(step.Request, 500)}
		if step.Request == "" || unwanted(step.Words()) != "" {
			return step, ""
		}
		return step, prompts.MenuKey(step.Label)
	})
}

// Differing are the n ideas of a menu's list that differ most from one another, from the offered ones its item's
// menus lately held and from the account's recent work, which brief holds (ideas.Compiler.Select). lost says what
// was lost in choosing, if anything.
func Differing(ctx context.Context, by ideas.Compiler, brief ideas.Brief, prompt string, list, offered []Step, n int) (picked []Step, lost string) {
	brief.Request = prompt
	words := func(step Step) string { return strings.TrimSpace(step.Label + ". " + step.Request) }
	for _, step := range offered {
		brief.Beside = append(brief.Beside, words(step))
	}
	texts := make([]string, len(list))
	for i, step := range list {
		texts[i] = words(step)
	}
	chosen, _, lost := by.Select(ctx, brief, texts, n)
	picked = make([]Step, len(chosen))
	for i, at := range chosen {
		picked[i] = list[at]
	}
	return picked, lost
}
