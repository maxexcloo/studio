package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"unicode"

	"golang.org/x/sync/errgroup"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// promptWriters is how many of a call's prompts are written at once, each by its own writer call.
const promptWriters = 12

// errScenes tells the model Studio could not write a batch's scenes, so it writes them itself.
var errScenes = errors.New("Studio could not write these scenes; write each prompt yourself in prompts")

var sceneInstruction = prompts.Lines(`Write one visual generation prompt for one picture or clip, alone or of a series, of what the person asks for (the user message). Keep all of it and never add anything it rules out. Make anything general particular: name the job, sport, dish or breed. Drawn choices only fill what it leaves open: take the options that suit it best and leave out any that clash.`,
	prompts.Craft, prompts.JSON(`{"prompt": "<prompt>"}`))

var skeletonInstruction = prompts.Lines(`Most of the person's recent visual generation prompts share the same words at the start or end, so their results come out alike. Rewrite the prompt (the user message) so it no longer opens or ends with the words named below: keep every subject, detail, style and look it describes, and change only the wording and order.`,
	prompts.Craft, prompts.JSON(`{"prompt": "<prompt>"}`))

// eachPrompt has the chat's model write a prompt for each of messages, one writer call each, so no prompt sees the
// others and none takes on their sentence skeleton. wrote takes each as it comes, with the model that wrote it, from several calls at once. One that
// can't be written keeps those not begun from being asked for.
func (s *service) eachPrompt(ctx context.Context, a store.Account, model string, messages [][]radiance.ChatMessage, wrote func(i int, prompt, model string)) error {
	ctx = radiance.WithPrompts(radiance.WithJob(ctx, "chat-prompts"), 1)
	_, unwanted, err := s.writing(ctx, a.ID, "chats")
	if err != nil {
		return err
	}
	var g errgroup.Group
	g.SetLimit(promptWriters)
	var failed atomic.Bool
	for i := range messages {
		g.Go(func() error {
			if failed.Load() || ctx.Err() != nil {
				return context.Cause(ctx)
			}
			ctx, writers := radiance.WithWriters(ctx)
			told := false
			reply, err := writeAs(ctx, s, a, model, messages[i], func(reply *struct{ Prompt string }) string {
				if reply.Prompt = strings.TrimSpace(reply.Prompt); reply.Prompt == "" {
					return `Your reply's "prompt" was empty.`
				}
				// A second try goes on to generate, which tells the chat's model why it refuses it.
				if told {
					return ""
				}
				told = true
				return unwanted(reply.Prompt)
			})
			if err != nil {
				failed.Store(true)
				return err
			}
			wrote(i, reply.Prompt, writers.Last())
			return nil
		})
	}
	return g.Wait()
}

// progress shows on the conversation that total prompts are being written, and returns what to call
// as each is.
func (s *service) progress(a store.Account, c Conversation, total int) func() {
	var mu sync.Mutex
	done := 0
	s.wait(a.ID, c.ID, writingPrompts(done, total))
	return func() {
		mu.Lock()
		defer mu.Unlock()
		done++
		s.wait(a.ID, c.ID, writingPrompts(done, total))
	}
}

// writeScenes replaces the shared prompt of a generate call asking for scenes with a prompt for
// each scene.
func (s *service) writeScenes(ctx context.Context, a store.Account, c Conversation, arguments json.RawMessage, scenes int) (json.RawMessage, error) {
	if scenes < 1 {
		return arguments, nil
	}
	messages, err := s.scenePrompts(ctx, a, c, arguments, scenes)
	if err != nil {
		return nil, err
	}
	list := make([]string, scenes)
	progressed, shared := s.progress(a, c, scenes), generatePrompts(string(arguments))
	if err := s.eachPrompt(ctx, a, s.writerModel(ctx, a, c.Model), messages, func(i int, prompt, model string) {
		progressed()
		wrote(ctx, shared[0], prompt, store.StepWritten, model)
		list[i] = prompt
	}); err != nil {
		return nil, fmt.Errorf("%w: %w", errScenes, err)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &raw); err != nil {
		return nil, err
	}
	// Titles name prompts the call gave, which scenes replace.
	delete(raw, "titles")
	return withPrompts(raw, list)
}

// scenePrompts asks for the prompt of each scene of a generate call, each written alone with its own
// drawn choices, as Dream writes its ideas.
func (s *service) scenePrompts(ctx context.Context, a store.Account, c Conversation, arguments json.RawMessage, scenes int) ([][]radiance.ChatMessage, error) {
	var args struct {
		Prompt     string
		Characters []string
	}
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	if scenes > maxPrompts {
		return nil, errors.New("Ask for at most 100 scenes at a time")
	}
	if strings.TrimSpace(args.Prompt) == "" {
		return nil, errors.New("Give what every scene shares in prompt")
	}
	steering, err := s.taste(ctx, a.ID, "chats")
	if err != nil {
		return nil, err
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, arguments)
	if err != nil {
		return nil, plugin.ToolError{Message: plugin.ToolRefusal(err)}
	}
	guide := ""
	if catalogue, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
		guides, err := s.guides(ctx, a, catalogue, model)
		if err != nil {
			return nil, err
		}
		if len(guides) > 0 {
			guide = prompts.Guide(model, guides)
		}
	}
	people := ""
	if len(args.Characters) > 0 {
		saved, err := s.Store.Characters(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		saved = slices.DeleteFunc(saved, func(c store.Character) bool {
			return !slices.ContainsFunc(args.Characters, func(name string) bool { return strings.EqualFold(c.Name, strings.TrimSpace(name)) })
		})
		if len(saved) > 0 {
			people = "Every picture shows these people. Studio puts their descriptions before your prompt, so refer to them by a few words of their look, never by name, and describe nobody else in their place:\n" + described(saved)
		}
	}
	rng := seeded()
	cues, err := prompts.OpenCues(rng, args.Prompt, scenes, func(n int) ([]prompts.Scene, error) { return s.scenes(ctx, a.ID, rng, n) }, varietyAxes(c.Variety)...)
	if err != nil {
		return nil, err
	}
	messages := make([][]radiance.ChatMessage, scenes)
	for i, cue := range cues {
		// A chat at low Variety keeps its scenes close, so draws nothing.
		drawn := "Drawn choices for this picture: " + cue
		if c.Variety == "low" {
			drawn = strings.TrimSpace(variety["low"])
		}
		messages[i] = written(a, prompts.Lines(sceneInstruction, guide, steering, people, drawn, prompts.Examples(rng, 1)), args.Prompt)
	}
	return messages, nil
}

// withPrompts are a generate call's arguments queueing these prompts.
func withPrompts(args map[string]json.RawMessage, list []string) (json.RawMessage, error) {
	delete(args, "prompt")
	args["prompts"], _ = json.Marshal(list)
	return json.Marshal(args)
}

// clauseWords is how many words open or end a prompt for its skeleton.
const clauseWords = 6

// ends are a prompt's first and last clauseWords words, lowercase without punctuation, or empty
// for a shorter prompt.
func ends(prompt string) (opening, closing string) {
	words := strings.FieldsFunc(strings.ToLower(prompt), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
	if len(words) < 2*clauseWords {
		return "", ""
	}
	return strings.Join(words[:clauseWords], " "), strings.Join(words[len(words)-clauseWords:], " ")
}

// skeleton are the 0-based positions of a generate call's prompts that open or end like most of
// the call's and the thread's latest prompts, with the words they share, leaving out words the
// person's own request or standing instructions give. A thread's first prompts have only each other
// to go by, so two alike are enough there, and the first keeps its words.
func skeleton(before []string, arguments, own string) map[int][]string {
	pool := append(before[max(0, len(before)-avoided):len(before):len(before)], generatePrompts(arguments)...)
	first := len(before) == 0
	if len(pool) < 4 && (!first || len(pool) < 2) {
		return nil
	}
	counts := map[string]int{}
	for _, prompt := range pool {
		opening, closing := ends(prompt)
		counts["^"+opening]++
		counts["$"+closing]++
	}
	asked := " " + strings.Join(strings.FieldsFunc(strings.ToLower(own), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }), " ") + " "
	out := map[int][]string{}
	for i, prompt := range generatePrompts(arguments) {
		if first && i == 0 {
			continue
		}
		opening, closing := ends(prompt)
		for _, clause := range []string{"^" + opening, "$" + closing} {
			if len(clause) > 1 && 2*counts[clause] > len(pool) && !strings.Contains(asked, " "+clause[1:]+" ") {
				out[i] = append(out[i], clause[1:])
			}
		}
	}
	return out
}

// rewriteSkeleton rewrites each prompt at positions, alone, away from the words it shares with
// most of the thread.
func (s *service) rewriteSkeleton(ctx context.Context, a store.Account, model string, arguments json.RawMessage, positions map[int][]string) (json.RawMessage, error) {
	list := generatePrompts(string(arguments))
	order := slices.Sorted(maps.Keys(positions))
	messages := make([][]radiance.ChatMessage, len(order))
	for i, p := range order {
		messages[i] = written(a, skeletonInstruction+"\nShared words: \""+strings.Join(positions[p], `" and "`)+`"`, list[p])
	}
	if err := s.eachPrompt(ctx, a, model, messages, func(i int, prompt, model string) {
		wrote(ctx, list[order[i]], prompt, store.StepReworded, model)
		list[order[i]] = prompt
	}); err != nil {
		return nil, err
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return withPrompts(args, list)
}
