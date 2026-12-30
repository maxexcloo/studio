package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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

// lookedBack is how many of a thread's latest prompts are shown to a writer that takes from them what
// a prompt refers to.
const lookedBack = 30

// mostSaid is about how many bytes of the person's messages a rewriter is shown, the newest first.
const mostSaid = 24000

// eachRewritten is the reply of a writer rewriting several prompts.
var eachRewritten = prompts.JSON(`{"prompts": ["<prompt>"]}`) + " Give one for each prompt given, in order."

// keepAsked holds a rewriter to what the person asked for.
const keepAsked = `Keep the subject as written, with their ethnicity, gender, age, build and hair, and keep the direction of the outfit, the style, medium and format. Keep everything the person asked for below, in any of their messages unless a later one changes it, and never add anything they rule out.`

var rewriteInstruction = prompts.Lines(`Some of the person's visual generation prompts nearly copy earlier ones. Rewrite each as another picture of the same subject: vary only its action, pose, setting and clothing details, and of those only what the person leaves open. Keep each about as long as it was.`,
	keepAsked, prompts.Craft, eachRewritten)

// closeInstruction is rewriteInstruction for a chat at low Variety, whose prompts stay close.
var closeInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones word for word. Rewrite each with one or two small details changed, such as pose, expression or lighting, no two alike, and keep everything else as written.`,
	keepAsked, eachRewritten)

var standaloneInstruction = prompts.Lines(`Some of the person's visual generation prompts refer to another prompt or an earlier turn, such as "the same woman" or "as before". The generation model sees each prompt alone. Rewrite each so it is complete on its own: spell out the subject, setting, style and details it refers to, taking them from the earlier prompts, and keep everything else as written.`,
	eachRewritten)

// refersBack are the 0-based positions of a generate call's prompts that refer to another prompt
// or an earlier turn.
func refersBack(arguments string) []int {
	var out []int
	for i, prompt := range GeneratePrompts(arguments) {
		if prompts.RefersBack(prompt) != "" {
			out = append(out, i)
		}
	}
	return out
}

// GeneratePrompts are the prompts a generate call's arguments queue.
func GeneratePrompts(arguments string) []string {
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

// EarlierPrompts are the prompts of the generate calls among earlier ones.
func EarlierPrompts(earlier []radiance.ChatCall) []string {
	var out []string
	for _, call := range earlier {
		if call.Function.Name == "generate" {
			out = append(out, GeneratePrompts(call.Function.Arguments)...)
		}
	}
	return out
}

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

// theirWords is what a rewriter is told of what the person asked for: their messages, oldest first and
// the oldest left out past mostSaid, then the chat's standing instructions.
func theirWords(said []string, standing string) string {
	from, size := len(said), 0
	for from > 0 && (from == len(said) || size+len(said[from-1]) <= mostSaid) {
		from--
		size += len(said[from])
	}
	var out string
	if from < len(said) {
		messages, _ := json.Marshal(said[from:])
		out = "\nThe person's messages in this chat, oldest first, for what they want shown and left out: " + string(messages)
	}
	if standing = strings.TrimSpace(standing); standing != "" {
		out += "\nThe person's standing instructions for this chat, which hold unless a message says otherwise:\n" + standing
	}
	return out
}

// rewriteRepeats has the prompts at positions, which repeat earlier ones, varied where the person leaves
// them open, or with a detail changed at low Variety. The writer is told all the person asked for, but
// not the earlier prompts, as one shown them copies them, and asked once more where a prompt still
// repeats one.
func (s *Service) rewriteRepeats(ctx context.Context, a store.Account, model string, c wire.Conversation, args json.RawMessage, positions []int, check PromptCheck) (json.RawMessage, error) {
	list, instruction := GeneratePrompts(string(args)), rewriteInstruction
	if c.Variety == "low" {
		instruction = closeInstruction
	}
	return s.rewritePrompts(ctx, a, model, instruction+theirWords(check.Said, c.Instructions), args, positions, func(fresh []string) string {
		for i, p := range positions {
			list[p] = fresh[i]
		}
		if given, _ := json.Marshal(map[string][]string{"prompts": list}); len(check.repeats(c, string(given))) > 0 {
			return "Some of your prompts still repeat an earlier one or each other. Vary more of what the person leaves open, and nothing they asked for."
		}
		return ""
	})
}

// rewrites is a rewriter's reply, usable once it holds each prompt and nothing Taste rules out.
type rewrites struct {
	Prompts []string
	usable  bool
}

func (r rewrites) Usable() bool { return r.usable }

// rewritePrompts has the chat's model rewrite the prompts at positions of a generate call's
// arguments as instruction says. flawed is why its first reply should be written again, though it
// could be used, or "".
func (s *Service) rewritePrompts(ctx context.Context, a store.Account, model, instruction string, arguments json.RawMessage, positions []int, flawed func(fresh []string) string) (json.RawMessage, error) {
	ctx = radiance.WithJob(ctx, "chat-prompts")
	prompts := GeneratePrompts(string(arguments))
	repeating := make([]string, len(positions))
	for i, p := range positions {
		repeating[i] = prompts[p]
	}
	given, _ := json.Marshal(repeating)
	_, unwanted, err := s.Writing(ctx, a.ID, "chats")
	if err != nil {
		return nil, err
	}
	always, err := s.Always(ctx, a.ID, "chats")
	if err != nil {
		return nil, err
	}
	ctx, writers := radiance.WithWriters(radiance.WithPrompts(ctx, len(positions)))
	rewritten, err := assistant.WriteAs(ctx, s.Service, a, model, assistant.Written(a, instruction, string(given)), func(reply *rewrites) string {
		if len(reply.Prompts) != len(positions) {
			return fmt.Sprintf(`Your reply's "prompts" should hold %d prompts, one for each given.`, len(positions))
		}
		if why := unwanted(strings.Join(reply.Prompts, "\n")); why != "" {
			return why
		}
		reply.usable = true
		return flawed(reply.Prompts)
	})
	if err != nil {
		return nil, err
	}
	for i, p := range positions {
		if prompt := strings.TrimSpace(rewritten.Prompts[i]); prompt != "" {
			Wrote(ctx, prompts[p], prompt, store.PromptStep{Step: store.StepReworded, Model: writers.Last()})
			prompts[p] = completed(ctx, always, prompt)
		}
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return WithPrompts(args, prompts)
}
