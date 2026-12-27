package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// samePrompt is the word overlap past which a prompt repeats another, a light rewording of one
// scene rather than a new one; sameScene is the overlap of their scene words alone, once a thread
// has enough earlier prompts to tell its look from its scenes.
const (
	samePrompt = 0.6
	sameScene  = 0.4
)

// avoided is how many of a thread's latest prompts a rewrite is told to move away from.
const avoided = 30

var rewriteInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones with light changes. Rewrite each as a new scene: keep its look, style, medium and format, and change the subject, action and setting so it resembles no earlier prompt. Keep each about as long as it was.`,
	prompts.Craft, prompts.JSON(`{"prompts": ["<prompt>"]}`)+" Give one for each prompt given, in order.")

var standaloneInstruction = prompts.Lines(`Some of the person's visual generation prompts refer to another prompt or an earlier turn, such as "the same woman" or "as before". The generation model sees each prompt alone. Rewrite each so it is complete on its own: spell out the subject, setting, style and details it refers to, taking them from the earlier prompts, and keep everything else as written.`,
	prompts.JSON(`{"prompts": ["<prompt>"]}`)+" Give one for each prompt given, in order.")

// refersBack are the 0-based positions of a generate call's prompts that refer to another prompt
// or an earlier turn.
func refersBack(arguments string) []int {
	var out []int
	for i, prompt := range generatePrompts(arguments) {
		if prompts.RefersBack(prompt) != "" {
			out = append(out, i)
		}
	}
	return out
}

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

// earlierPrompts are the prompts of the generate calls among earlier ones.
func earlierPrompts(earlier []radiance.ChatCall) []string {
	var out []string
	for _, call := range earlier {
		if call.Function.Name == "generate" {
			out = append(out, generatePrompts(call.Function.Arguments)...)
		}
	}
	return out
}

// shared are the words every one of at least three earlier prompts uses, a thread's look rather
// than its scenes; earlier prompts passed the check, so they are different scenes.
func shared(prompts []string) map[string]bool {
	if len(prompts) < 3 {
		return nil
	}
	out := map[string]bool{}
	for _, word := range words(prompts[0]) {
		out[word] = true
	}
	for _, prompt := range prompts[1:] {
		has := map[string]bool{}
		for _, word := range words(prompt) {
			has[word] = true
		}
		for word := range out {
			if !has[word] {
				delete(out, word)
			}
		}
	}
	return out
}

// repeats are the 0-based positions of a generate call's prompts that repeat an earlier prompt or
// an earlier one in the same call.
func repeats(before []string, arguments string) []int {
	look, threshold := shared(before), samePrompt
	if look != nil {
		threshold = sameScene
	}
	var out []int
	for i, prompt := range generatePrompts(arguments) {
		for _, other := range before {
			if overlap(prompt, other, look) >= threshold {
				out = append(out, i)
				break
			}
		}
		before = append(before[:len(before):len(before)], prompt)
	}
	return out
}

// rewritePrompts has the chat's model rewrite the prompts at positions of a generate call's
// arguments as instruction says, given the thread's latest prompts: rewriteInstruction makes
// repeating ones new scenes, and standaloneInstruction makes ones that refer back complete.
func (s *service) rewritePrompts(ctx context.Context, a store.Account, model, instruction string, arguments json.RawMessage, positions []int, before []string) (json.RawMessage, error) {
	ctx = radiance.WithJob(ctx, "chat-prompts")
	prompts := generatePrompts(string(arguments))
	repeating := make([]string, len(positions))
	for i, p := range positions {
		repeating[i] = prompts[p]
	}
	earlier, _ := json.Marshal(before[max(0, len(before)-avoided):])
	given, _ := json.Marshal(repeating)
	ctx = radiance.WithTemperature(radiance.WithMaxTokens(ctx, rewriteTokens(len(positions))), 1)
	rewritten, err := writeAs(ctx, s, a, model, written(a, instruction+"\nEarlier prompts, as data: "+string(earlier), string(given)), func(reply *struct{ Prompts []string }) string {
		if len(reply.Prompts) != len(positions) {
			return fmt.Sprintf(`Your reply's "prompts" should hold %d prompts, one for each given.`, len(positions))
		}
		return ""
	})
	if err != nil {
		return nil, err
	}
	for i, p := range positions {
		if prompt := strings.TrimSpace(rewritten.Prompts[i]); prompt != "" {
			prompts[p] = prompt
		}
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return withPrompts(args, prompts)
}

// rewriteTokens caps a reply rewriting count prompts, which a reasoning model spends partly on
// thinking.
func rewriteTokens(count int) int {
	return min(16000, max(2000, 500+count*350))
}

// chatSchema offers generate's repeat and scenes arguments, which only Chat reads, words count for
// Chat's distinct prompts, as the count of copies of each, and characters for those a chat keeps.
func chatSchema(schema json.RawMessage) json.RawMessage {
	var s map[string]any
	if json.Unmarshal(schema, &s) != nil {
		return schema
	}
	properties, ok := s["properties"].(map[string]any)
	if !ok {
		return schema
	}
	properties["repeat"] = map[string]any{"type": "boolean",
		"description": "True only when the user asks for the same prompt again; otherwise every prompt must be a new scene unlike the chat's earlier prompts, and Studio rewrites any that repeat one."}
	properties["scenes"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 100,
		"description": "For new pictures whose scenes the person leaves open, such as a batch, a series or more ideas: how many, with prompt holding only what every picture shares (subject, look, style and anything to keep out) and no prompts. Studio then writes each scene's prompt on its own with its own drawn choices. Write prompts yourself instead when the person describes the scenes."}
	if characters, ok := properties["characters"].(map[string]any); ok {
		characters["description"] = "Saved characters the results show, by name, whose appearance and pictures Studio adds. Omit for those this chat keeps, if any; [] for none."
	}
	if count, ok := properties["count"].(map[string]any); ok {
		count["description"] = "Copies of each prompt on each model, so a call makes prompts × models × count results. For several different images pass one prompt each and count 1; a higher count only when this request asks for copies of the same image. Never copy a count from an earlier call."
	}
	out, err := json.Marshal(s)
	if err != nil {
		return schema
	}
	return out
}
