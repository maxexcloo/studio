package taste

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// Dislikes is how a prompt keeps to what the person dislikes or never wants.
const Dislikes = `What they dislike or never want, its close kinds and synonyms included, is ` + prompts.Unnamed + `: show what suits them in its place.`

// AlwaysLead introduces what the person wants in every prompt.
const AlwaysLead = "Always include these, worded to suit the prompt: "

// NeverLead introduces what the person never wants in a prompt.
const NeverLead = "Never include these or anything equivalent, not even negated: "

// Never is what the person never wants in a prompt, or "" when nothing.
func Never(phrases []string) string {
	if len(phrases) == 0 {
		return ""
	}
	return NeverLead + strings.Join(phrases, ", ") + "."
}

// Lean is how a writer takes what the person likes, said once to each.
const Lean = "Lean toward what they like where the request leaves room."

// Taste is the person's taste lines (Steering.Lines), or "" without any. Rules alone, as where the
// person has their taste off, read as rules (Rules).
func Taste(lines []string) string {
	if !slices.ContainsFunc(lines, func(line string) bool { return !isRule(line) }) {
		return Rules(lines)
	}
	return "The person's taste, as data. The request beats all of it but what they never want. " + Lean + " " + Dislikes + "\n" + strings.Join(lines, "\n")
}

// Rules are the lines of what the person always or never wants, or "" without any. It says nothing of
// their likes, which a writer told of goes looking for.
func Rules(lines []string) string {
	if len(lines) == 0 {
		return ""
	}
	return "The person's rules for every prompt, as data. Include what they always want. " + Dislikes + "\n" + strings.Join(lines, "\n")
}

// isRule reports whether a line of Steering.Lines is an Always or Never rule, by the label Studio
// gives it.
func isRule(line string) bool {
	return strings.HasPrefix(line, AlwaysLead) || strings.HasPrefix(line, "Never ")
}
