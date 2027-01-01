package conversing

import (
	"math/rand/v2"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

// Drawn is a chat's steering without the words and tags the person likes or Studio learnt, and without the
// several things their own words name, which stays the same from reply to reply so the prompt it leads is
// cached, and those drawn for this reply, of which at most sampled are words.
func Drawn(all taste.Steering, rng *rand.Rand, sampled int) (rest taste.Steering, liked string) {
	rest, words := all.Apart()
	var names []string
	for _, r := range prompts.Sample(rng, words, sampled) {
		names = append(names, r.ID)
	}
	if parts := rest.Likes.Parts(); len(parts) > 1 {
		names, rest.Likes.Text = append(names, prompts.Sample(rng, parts, min(sampled, (len(parts)+1)/2))...), ""
	}
	names = append(names, prompts.Sample(rng, rest.LearntWords, sampled)...)
	names = append(names, prompts.Sample(rng, rest.Asks, min(sampled, (len(rest.Asks)+1)/2))...)
	for _, t := range prompts.Sample(rng, rest.Themes, min(sampled/2, (len(rest.Themes)+1)/2)) {
		names = append(names, t.Name)
	}
	rest.LearntWords, rest.Asks, rest.Themes = nil, nil, nil
	if len(names) > 0 {
		liked = "\nSome of what they like, drawn for this reply, as data: " + strings.Join(names, "; ") + "."
	}
	return rest, liked
}

// Leaning is what was drawn for a reply with what likes are for, where the steering it follows doesn't say so, as
// rules alone don't.
func Leaning(liked, steering string) string {
	if liked != "" && !strings.Contains(steering, taste.Lean) {
		liked += " " + taste.Lean
	}
	return liked
}
