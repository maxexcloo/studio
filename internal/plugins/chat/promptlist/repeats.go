package promptlist

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
)

// A prompt repeats another when it swaps at most fewNew of its words and still shares samePrompt of
// them: one scene lightly reworded. A series the person asked for shares its subject, build, outfit
// and style, so neither their own words nor those of the thread's look count as shared.
const (
	samePrompt = 0.6
	fewNew     = 4
)

// inLook is how many earlier prompts use a word before it is the thread's look rather than a scene's.
const inLook = 3

// verbatim reports whether two prompts are the same but for case and spacing.
func verbatim(a, b string) bool {
	return strings.EqualFold(strings.Join(strings.Fields(a), " "), strings.Join(strings.Fields(b), " "))
}

// scene is a prompt's distinct words, but for minor ones.
func scene(prompt string) map[string]bool {
	out := map[string]bool{}
	for _, word := range assistant.Words(prompt) {
		if !assistant.MinorWords[word] {
			out[word] = true
		}
	}
	return out
}

// rewords reports whether a prompt's words are another's lightly changed. Those of asked and look are
// never counted as shared, and one of asked that only the prompt has makes it a scene of its own.
func rewords(prompt, other, asked map[string]bool, look map[string]int) bool {
	shared, fresh, kept := 0, 0, 0
	for word := range prompt {
		switch {
		case other[word]:
			kept++
			if !asked[word] && look[word] < inLook {
				shared++
			}
		case asked[word]:
			return false
		default:
			fresh++
		}
	}
	apart := fresh + len(other) - kept
	return fresh <= fewNew && float64(shared) >= samePrompt*float64(shared+apart)
}

// Repeats are the 0-based positions of the prompts of list that repeat one of before or an earlier one
// of list. asked is what the person asked for in the thread. A chat at low Variety asks for prompts
// close to one another, so only the same words repeat one there.
func Repeats(variety string, before, list []string, asked string) []int {
	own, look := scene(asked), map[string]int{}
	seen := make([]map[string]bool, 0, len(before)+len(list))
	add := func(words map[string]bool, scenes bool) {
		seen = append(seen, words)
		if scenes {
			for word := range words {
				look[word]++
			}
		}
	}
	for i, prompt := range before {
		// The same prompt run again is still one scene.
		add(scene(prompt), !slices.Contains(before[:i], prompt))
	}
	earlier := slices.Clone(before)
	var out []int
	for i, prompt := range list {
		words := scene(prompt)
		again := slices.ContainsFunc(earlier, func(other string) bool { return verbatim(prompt, other) }) ||
			variety != "low" && slices.ContainsFunc(seen, func(other map[string]bool) bool { return rewords(words, other, own, look) })
		if again {
			out = append(out, i)
		}
		add(words, !again)
		earlier = append(earlier, prompt)
	}
	return out
}
