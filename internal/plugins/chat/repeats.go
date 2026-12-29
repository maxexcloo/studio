package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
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

// lookedBack is how many of a thread's latest prompts are compared for a shared opening or ending, and
// shown to a writer that takes from them what a prompt refers to.
const lookedBack = 30

// eachRewritten is the reply of a writer rewriting several prompts.
var eachRewritten = prompts.JSON(`{"prompts": ["<prompt>"]}`) + " Give one for each prompt given, in order."

var rewriteInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones with light changes. Rewrite each as a new scene: keep its look, style, medium and format, and change the subject, action and setting, moving away from those of the words named for it that say what it shows. Keep each about as long as it was.`,
	prompts.Craft, eachRewritten)

// closeInstruction is rewriteInstruction for a chat at low Variety, whose prompts stay close.
var closeInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones word for word. Rewrite each with one or two small details changed, such as pose, expression or lighting, no two alike, and keep everything else as written.`,
	eachRewritten)

var standaloneInstruction = prompts.Lines(`Some of the person's visual generation prompts refer to another prompt or an earlier turn, such as "the same woman" or "as before". The generation model sees each prompt alone. Rewrite each so it is complete on its own: spell out the subject, setting, style and details it refers to, taking them from the earlier prompts, and keep everything else as written.`,
	eachRewritten)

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
	for _, word := range assistant.Words(prompts[0]) {
		out[word] = true
	}
	for _, prompt := range prompts[1:] {
		has := map[string]bool{}
		for _, word := range assistant.Words(prompt) {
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

// verbatim reports whether two prompts are the same but for case and spacing.
func verbatim(a, b string) bool {
	return strings.EqualFold(strings.Join(strings.Fields(a), " "), strings.Join(strings.Fields(b), " "))
}

// repeats are the 0-based positions of a generate call's prompts that repeat an earlier prompt or
// an earlier one in the same call. A chat at low Variety asks for prompts close to one another, so
// only the same words repeat one there.
func repeats(variety string, before []string, arguments string) []int {
	look, threshold := shared(before), samePrompt
	if look != nil {
		threshold = sameScene
	}
	var out []int
	for i, prompt := range generatePrompts(arguments) {
		for _, other := range before {
			if verbatim(prompt, other) || variety != "low" && assistant.Overlap(prompt, other, look) >= threshold {
				out = append(out, i)
				break
			}
		}
		before = append(before[:len(before):len(before)], prompt)
	}
	return out
}

// inCommon are the words prompt shares with the one of before most like it, in order, but for those of
// the thread's look and the person's own.
func inCommon(prompt string, before []string, own string) []string {
	look, closest, most := shared(before), "", -1.0
	for _, other := range before {
		if o := assistant.Overlap(prompt, other, look); o > most {
			closest, most = other, o
		}
	}
	theirs, asked := assistant.Words(closest), assistant.Words(own)
	var out []string
	for _, word := range assistant.Words(prompt) {
		if slices.Contains(theirs, word) && !assistant.MinorWords[word] && !look[word] && !slices.Contains(asked, word) && !slices.Contains(out, word) {
			out = append(out, word)
		}
	}
	return out
}

// rewriteRepeats has the prompts at positions, which repeat earlier ones, rewritten as new scenes, or
// with a detail changed at low Variety. The writer is told only the words to move away from, as one
// shown the earlier prompts copies them, and asked once more where a prompt still repeats one.
func (s *service) rewriteRepeats(ctx context.Context, a store.Account, model string, c Conversation, args json.RawMessage, positions []int, check promptCheck) (json.RawMessage, error) {
	list, instruction := generatePrompts(string(args)), closeInstruction
	if c.Variety != "low" {
		away := make([]string, len(positions))
		for i, p := range positions {
			away[i] = strings.Join(inCommon(list[p], slices.Concat(check.before, list[:p]), check.request+"\n"+c.Instructions), ", ")
		}
		instruction = rewriteInstruction + "\nWords to move away from, for each prompt in order:\n" + prompts.Numbered(away)
	}
	return s.rewritePrompts(ctx, a, model, instruction, args, positions, func(fresh []string) string {
		for i, p := range positions {
			list[p] = fresh[i]
		}
		if given, _ := json.Marshal(map[string][]string{"prompts": list}); len(check.repeats(c, string(given))) > 0 {
			return "Some of your prompts still repeat an earlier one or each other."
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
func (s *service) rewritePrompts(ctx context.Context, a store.Account, model, instruction string, arguments json.RawMessage, positions []int, flawed func(fresh []string) string) (json.RawMessage, error) {
	ctx = radiance.WithJob(ctx, "chat-prompts")
	prompts := generatePrompts(string(arguments))
	repeating := make([]string, len(positions))
	for i, p := range positions {
		repeating[i] = prompts[p]
	}
	given, _ := json.Marshal(repeating)
	_, unwanted, err := s.Writing(ctx, a.ID, "chats")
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
			wrote(ctx, prompts[p], prompt, store.StepReworded, writers.Last())
			prompts[p] = prompt
		}
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return withPrompts(args, prompts)
}

// chatArguments are what Chat says of generate's arguments in place of the tool's own words, in the
// order it offers them, last of all: repeat and scenes, which only Chat reads, and those that keep
// each prompt apart and let it queue as it is written.
var chatArguments = []struct{ name, schema, description string }{
	{"characters", "", "Saved characters the results show, by name, whose appearance and pictures Studio adds. Omit for those this chat keeps, if any; [] for none."},
	{"count", "", "Copies of each prompt on each model, so a call makes prompts × models × count results. For several different images pass one prompt each and count 1; a higher count only when this request asks for copies of the same image. Never copy a count from an earlier call."},
	{"repeat", `{"type":"boolean"}`, "True only when the user asks for the same prompt again; otherwise Studio rewrites any prompt that repeats an earlier one of the chat."},
	{"scenes", `{"type":"integer","minimum":1,"maximum":100}`, "For new pictures whose scene the person leaves open, a single one included: exactly as many as they ask for, always with prompt, and no prompts. Studio then writes each scene's prompt on its own with its own drawn choices. Write prompts yourself instead when the person describes the scenes."},
	{"prompt", "", "With scenes: only what every picture shows, in the request's own words (subject, look, style, any place or activity it names and anything to keep out) and nothing you add, such as \"Dogs, as film photographs\"; never empty. Without scenes: one finished, standalone prompt (never referring to earlier prompts or turns)."},
	{"total", "", "With prompts: how many images they make in all, counting other calls for the same request. Give it after every other argument and before prompts."},
	{"prompts", "", "Several distinct, standalone prompts, always the last argument: each starts as soon as you finish writing it."},
}

// chatSchema is generate's schema as Chat offers it, with chatArguments after its other arguments,
// which keep their order.
func chatSchema(schema json.RawMessage) json.RawMessage {
	var s map[string]json.RawMessage
	if json.Unmarshal(schema, &s) != nil {
		return schema
	}
	names, properties := ordered(s["properties"])
	if names == nil {
		return schema
	}
	for _, own := range chatArguments {
		property, ok := properties[own.name]
		if !ok {
			if own.schema == "" {
				continue
			}
			property = json.RawMessage(own.schema)
		}
		if own.description != "" {
			var fields map[string]json.RawMessage
			if json.Unmarshal(property, &fields) != nil {
				return schema
			}
			fields["description"], _ = json.Marshal(own.description)
			property, _ = json.Marshal(fields)
		}
		properties[own.name] = property
		names = append(slices.DeleteFunc(names, func(name string) bool { return name == own.name }), own.name)
	}
	var b bytes.Buffer
	for i, name := range names {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := json.Marshal(name)
		b.Write(key)
		b.WriteByte(':')
		b.Write(properties[name])
	}
	s["properties"] = json.RawMessage("{" + b.String() + "}")
	out, err := json.Marshal(s)
	if err != nil {
		return schema
	}
	return out
}

// ordered reads a JSON object's values with its names in the order written, or nil for anything else.
func ordered(object json.RawMessage) ([]string, map[string]json.RawMessage) {
	var values map[string]json.RawMessage
	if json.Unmarshal(object, &values) != nil {
		return nil, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(object))
	_, _ = decoder.Token()
	var names []string
	for decoder.More() {
		token, _ := decoder.Token()
		name, _ := token.(string)
		var value json.RawMessage
		if decoder.Decode(&value) != nil {
			return nil, nil
		}
		names = append(names, name)
	}
	return names, values
}
