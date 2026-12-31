package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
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
const keepAsked = `Keep the subject as written, with their ethnicity, gender, age, build and hair, and keep the direction of the outfit, the style, medium and format. Keep everything the person asked for below, in any of their messages unless a later one changes it, and never add anything they rule out.`

var rewriteInstruction = prompts.Lines(`Some of the person's visual generation prompts nearly copy earlier ones. Rewrite each as another picture of the same subject: vary only its action, pose, setting and clothing details, and of those only what the person leaves open. Keep each about as long as it was.`,
	keepAsked, prompts.Craft, eachRewritten)

// closeInstruction is rewriteInstruction for a chat at low Variety, whose prompts stay close.
var closeInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones word for word. Rewrite each with one or two small details changed, such as pose, expression or lighting, no two alike, and keep everything else as written.`,
	keepAsked, eachRewritten)

var standaloneInstruction = prompts.Lines(`Some of the person's visual generation prompts refer to another prompt or an earlier turn, such as "the same woman" or "as before". The generation model sees each prompt alone. Rewrite each so it is complete on its own: spell out the subject, setting, style and details it refers to, taking them from the earlier prompts, a person's age, face and features word for word as they first gave them, and keep everything else as written.`,
	eachRewritten)

var sharedInstruction = prompts.Lines(`Each of these prompts is for a picture of its own in one batch, and says some of it in the same words as others of the batch. Write each again as the same picture, without the wording named for it: who and what it shows, what happens and where all stay. Say it in words that belong to this picture alone, or leave it out where it says nothing of this picture. Where its opening is named, open on something else.`,
	`Keep everything the person asks for below, at the strength they ask it, and never add anything they rule out.`, eachRewritten)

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

// rewriteShared has the prompts that share wording nobody asked for written again without it, once more where
// any still has it.
func (s *Service) rewriteShared(ctx context.Context, a accounts.Account, model string, c wire.Conversation, args json.RawMessage, shared map[int]promptlist.Stock, check promptlist.Check) (json.RawMessage, error) {
	positions := slices.Sorted(maps.Keys(shared))
	named, said := make([]promptlist.Stock, len(positions)), []string{}
	for i, p := range positions {
		named[i] = shared[p]
		for _, phrase := range append(slices.Clone(shared[p].Phrases), shared[p].Opening) {
			if phrase != "" && !slices.Contains(said, phrase) {
				said = append(said, phrase)
			}
		}
	}
	list, data := promptlist.Of(string(args)), listed(named)
	return s.rewritePrompts(ctx, a, model, sharedInstruction+"\nWhat each shares, in the prompts' order, as data: "+data+theirWords(check.Said, c.Instructions), args, positions, func(fresh []string) string {
		for i, p := range positions {
			list[p] = fresh[i]
		}
		given, _ := json.Marshal(map[string][]string{"prompts": list})
		if still := check.Shared(c, string(given)); len(still) > 0 {
			left := make([]promptlist.Stock, 0, len(still))
			for _, p := range slices.Sorted(maps.Keys(still)) {
				left = append(left, still[p])
			}
			return "Some of your prompts still say what others of the batch say: " + listed(left) + ". Write those without it."
		}
		return ""
	}, assistant.MenuText("The batch shared: "+strings.Join(said, "; "), 300))
}

func listed(stock []promptlist.Stock) string {
	raw, _ := json.Marshal(stock)
	return string(raw)
}

// rewrites is a rewriter's reply, usable once it holds each prompt and nothing Taste rules out.
type rewrites struct {
	Prompts []string
	usable  bool
}

func (r rewrites) Usable() bool { return r.usable }

// rewritePrompts has the chat's model rewrite the prompts at positions of a generate call's
// arguments as instruction says. flawed is why its first reply should be written again, though it
// could be used, or "", and why says in Prompt History what they were rewritten for.
func (s *Service) rewritePrompts(ctx context.Context, a accounts.Account, model, instruction string, arguments json.RawMessage, positions []int, flawed func(fresh []string) string, why ...string) (json.RawMessage, error) {
	ctx = radiance.WithJob(ctx, "chat-prompts")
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
	ctx, writers := radiance.WithWriters(radiance.WithPrompts(ctx, len(positions)))
	rewritten, err := assistant.WriteAs(ctx, s.Service, a, model, assistant.Written(a, instruction, string(given)), func(reply *rewrites) string {
		if len(reply.Prompts) != len(positions) {
			return fmt.Sprintf(`Your reply's "prompts" should hold %d prompts, one for each given.`, len(positions))
		}
		if ruled := unwanted(strings.Join(reply.Prompts, "\n")); ruled != "" {
			return ruled
		}
		reply.usable = true
		return flawed(reply.Prompts)
	})
	if err != nil {
		return nil, err
	}
	for i, p := range positions {
		if prompt := strings.TrimSpace(rewritten.Prompts[i]); prompt != "" {
			Wrote(ctx, prompts[p], prompt, provenance.PromptStep{Step: provenance.StepReworded, Model: writers.Last(), Detail: strings.Join(why, "")})
			prompts[p] = completed(ctx, always, prompt)
		}
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return promptlist.With(args, prompts)
}
