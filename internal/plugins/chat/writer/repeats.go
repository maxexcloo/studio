package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// lookedBack is how many of a thread's latest prompts are shown to a writer that takes from them what
// a prompt refers to.
const lookedBack = 30

// mostSaid is about how many bytes of the person's messages a rewriter is shown, the newest first.
const mostSaid = 24000

// eachRewritten is the reply of a writer rewriting several prompts.
var eachRewritten = prompts.JSON(`{"prompts": ["<prompt>"]}`) + " Give one for each prompt given, in order."

// keepAsked holds a rewriter to what the person asked for.
const keepAsked = `Keep who is shown as written, and everything the person asked for below, in any of their messages unless a later one changes it, and never add anything they rule out.`

var rewriteInstruction = prompts.Lines(`Some of the person's visual generation prompts nearly copy earlier ones. Rewrite each as another picture of the same subject, in the same style and about as long, varying only what the person leaves open.`,
	keepAsked, prompts.Craft, eachRewritten)

// closeInstruction is rewriteInstruction for a chat at low Variety, whose prompts stay close.
var closeInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones word for word. Rewrite each with one or two small details changed, no two alike, and keep everything else as written.`,
	keepAsked, eachRewritten)

var standaloneInstruction = prompts.Lines(`Some of the person's visual generation prompts lean on another prompt or an earlier turn. The generation model sees each prompt alone. Rewrite each so it is complete on its own: spell out what it refers to from the earlier prompts, a person word for word as they first described them, and keep everything else as written.`,
	eachRewritten)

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
func (s *Service) rewriteRepeats(ctx context.Context, a accounts.Account, model string, c wire.Conversation, args json.RawMessage, positions []int, check promptlist.Check) (json.RawMessage, error) {
	list, instruction := promptlist.Of(string(args)), rewriteInstruction
	if c.Variety == "low" {
		instruction = closeInstruction
	}
	return s.rewritePrompts(ctx, a, model, instruction+theirWords(check.Said, c.Instructions), args, positions, func(fresh []string) string {
		for i, p := range positions {
			list[p] = fresh[i]
		}
		if given, _ := json.Marshal(map[string][]string{"prompts": list}); len(check.Repeating(c, string(given))) > 0 {
			return "Some of your prompts still repeat an earlier one or each other. Vary more of what the person leaves open, and nothing they asked for."
		}
		return ""
	})
}

// completed is a prompt a writer of Chat's wrote with what Taste always includes added where it still lacks
// it, as generation refuses it otherwise, which its Prompt History shows.
func completed(ctx context.Context, always taste.Steering, prompt string) string {
	whole := always.Complete(prompt)
	Wrote(ctx, prompt, whole, provenance.PromptStep{Step: provenance.StepTaste})
	return whole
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
func (s *Service) rewritePrompts(ctx context.Context, a accounts.Account, model, instruction string, arguments json.RawMessage, positions []int, flawed func(fresh []string) string) (json.RawMessage, error) {
	ctx = asking.WithJob(ctx, "chat-prompts")
	prompts := promptlist.Of(string(arguments))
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
	var asked struct {
		SetAside []string `json:"set_aside"`
	}
	_ = json.Unmarshal(arguments, &asked)
	always = always.Without(asked.SetAside)
	ctx, writers := asking.WithWriters(asking.WithPrompts(ctx, len(positions)))
	rewritten, err := choosing.WriteAs(ctx, s.Texts(), a, model, assistant.Written(a, instruction, string(given)), func(reply *rewrites) string {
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
			Wrote(ctx, prompts[p], prompt, provenance.PromptStep{Step: provenance.StepReworded, Model: writers.Last()})
			prompts[p] = completed(ctx, always, prompt)
		}
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return promptlist.With(args, prompts)
}
