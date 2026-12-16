package chat

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// samePrompt is the word overlap past which a prompt repeats another, a light rewording of one
// scene rather than a new one.
const samePrompt = 0.6

// generatePrompts are the prompts a generate call's arguments queue.
func generatePrompts(arguments string) []string {
	var args struct {
		Prompt  string   `json:"prompt"`
		Prompts []string `json:"prompts"`
	}
	if json.Unmarshal([]byte(arguments), &args) != nil {
		return nil
	}
	if args.Prompt != "" {
		return append([]string{args.Prompt}, args.Prompts...)
	}
	return args.Prompts
}

// repeats are the 1-based positions of a generate call's prompts that repeat a prompt of an
// earlier call or an earlier one in the same call.
func repeats(earlier []radiance.ChatCall, arguments string) []int {
	var before []string
	for _, call := range earlier {
		if call.Function.Name == "generate" {
			before = append(before, generatePrompts(call.Function.Arguments)...)
		}
	}
	var out []int
	for i, prompt := range generatePrompts(arguments) {
		for _, other := range before {
			if overlap(prompt, other) >= samePrompt {
				out = append(out, i+1)
				break
			}
		}
		before = append(before, prompt)
	}
	return out
}

// repeatNudge sends a call whose prompts repeat earlier ones back to be rewritten.
func repeatNudge(positions []int) map[string]string {
	list := make([]string, len(positions))
	for i, p := range positions {
		list[i] = fmt.Sprint(p)
	}
	return map[string]string{"error": "Nothing was queued: prompts " + strings.Join(list, ", ") +
		" repeat an earlier prompt with light changes. Call generate again with those rewritten as new scenes in fresh wording and details. If the person asked for the same prompt again, call it unchanged."}
}
