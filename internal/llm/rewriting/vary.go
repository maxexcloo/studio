package rewriting

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

// metaVariation matches a phrase that asks for a variation rather than showing one, such as "random outfit".
var metaVariation = regexp.MustCompile(`\b(?:random|varied|different|another)\s+[a-z]+`)

// copiedMeta is the first phrase of a variation that asks for one and the base prompt didn't have, or nothing.
func copiedMeta(before, after string) string {
	phrases := func(text string) []string {
		return metaVariation.FindAllString(strings.ToLower(strings.Join(strings.Fields(quotation.ReplaceAllString(text, ".")), " ")), -1)
	}
	had := phrases(before)
	for _, phrase := range phrases(after) {
		if !slices.Contains(had, phrase) {
			return phrase
		}
	}
	return ""
}

// MaxVariations caps the prompts one request varies into, and defaultVariations is how many an unset count gives.
const (
	MaxVariations     = 8
	defaultVariations = 4
)

// VariationCount is how many variations a request asks for, in 2 to MaxVariations.
func VariationCount(n int) int {
	if n < 2 {
		return defaultVariations
	}
	return min(n, MaxVariations)
}

// Vary has brief's ideas each vary prompt, in what change names or, without one, in whatever suits the prompt.
// An edit's are each an instruction for the picture that prompt made. direction is the prompt's context.
func Vary(brief *ideas.Brief, prompt, change, direction string, edit bool) {
	brief.Request, brief.Source, brief.Context = change, prompt, direction
	brief.Most = MaxVariations
	brief.Goal = "Each idea is a variation of the prompt to vary: one distinct, concrete visual choice for what the person names, never the same choice in other words. Everything they don't name stays as it is."
	if change == "" {
		brief.Goal = "Each idea takes the prompt to vary in a direction of its own and says what changes, keeping who or what it shows. " + taste.LikesLead
	}
	brief.Rules = "Rewrite the prompt to vary so that it carries the idea out, keeping everything the idea doesn't change."
	if edit {
		// Edits say alike what stays, so they don't compare as rewrites of the picture's prompt.
		brief.Source, brief.Context = "", strings.TrimSpace(direction+"\nThe prompt that made the picture: "+prompt)
		brief.Goal = "Each idea is one distinct, concrete change to the picture they have, for what the person names, never the same choice in other words. Everything they don't name stays as it is."
		brief.Rules = "The prompt is the instruction for the edit that carries the idea out. " + prompts.Edit
	}
	brief.Check = ideas.Checks(brief.Unwanted, func(varied string) string {
		if phrase := cmp.Or(copiedComparative(change, prompt, varied), copiedMeta(prompt, varied)); phrase != "" {
			return fmt.Sprintf("Your prompt used the phrase %q; state a concrete, standalone visual choice instead.", phrase)
		}
		return ""
	})
}
