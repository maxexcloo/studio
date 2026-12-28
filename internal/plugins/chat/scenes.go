package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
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

// planInstruction asks for every picture's idea at once, as writers that each see one picture all
// settle on the same first idea, and the same person.
const planInstruction = `Name one idea for each of %d pictures or clips made from what the person asks for (the user message). Another writer turns each into a prompt without seeing the rest. Every idea keeps all they ask for and nothing they rule out. In at most 20 words, say who or what it shows, what they are doing and where, naming the job, sport, dish or breed.
Whatever the request leaves open differs in every idea: no two share a job, sport, dish, breed, action, kind of place or thing in hand. Whatever it asks to be the same stays the same.
Where it leaves people open, each is a different adult: spread them over men and women, every decade from the twenties to the eighties, and builds, skin tones, hair and clothes, with no feature or garment given twice.`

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

// ideas names what each of a brief's pictures shows, all in one call so each is particular and no
// two alike. A picture whose idea is missing, repeats another or names what Taste never includes
// has "".
func (s *service) ideas(ctx context.Context, a store.Account, model string, brief sceneBrief) ([]string, error) {
	n := len(brief.open)
	titles, err := s.lately(ctx, a.ID, "")
	if err != nil {
		return nil, err
	}
	lately := ""
	if len(titles) > 0 {
		lately = "Made lately, as data; where the request leaves the subject open, choose others: " + strings.Join(titles, "; ") + "."
	}
	suggested := make([]string, n)
	for i, open := range brief.open {
		suggested[i] = open.Suggested
	}
	instruction := prompts.Lines(fmt.Sprintf(planInstruction, n), prompts.JSON(`{"ideas": ["<idea>"]}`), brief.steering, brief.people, lately,
		"Suggestions drawn for each idea, in order: use one only where it suits the request, and leave out the rest:\n"+prompts.Numbered(suggested))
	reply, err := writeAs(radiance.WithPrompts(radiance.WithJob(ctx, "chat-plan"), n), s, a, model, written(a, instruction, brief.request),
		func(*struct{ Ideas []string }) string { return "" })
	if err != nil {
		return nil, err
	}
	out := make([]string, n)
	for i, idea := range reply.Ideas[:min(n, len(reply.Ideas))] {
		idea = strings.Join(strings.Fields(idea), " ")
		if brief.unwanted(idea) == "" && !slices.ContainsFunc(out, func(other string) bool { return strings.EqualFold(idea, other) }) {
			out[i] = idea
		}
	}
	return out, nil
}

// eachScene has a prompt written for each of a brief's pictures (eachPrompt), from an idea of its own
// where there are several, and shows on the conversation how many are. Without its idea, a picture is
// written from the choices drawn for it.
func (s *service) eachScene(ctx context.Context, a store.Account, c Conversation, brief sceneBrief, scenes int, wrote func(i int, prompt, model string)) error {
	progressed := s.progress(a, c, scenes)
	ctx, model := s.writerModel(ctx, a, c.Model)
	ideas := make([]string, scenes)
	if len(brief.open) > 1 {
		if named, err := s.ideas(ctx, a, model, brief); err == nil {
			ideas = named
		} else if ctx.Err() == nil {
			slog.Warn("Chat could not name an idea for each picture", "conversation", c.ID, "error", err)
		}
	}
	messages := make([][]radiance.ChatMessage, scenes)
	for i, idea := range ideas {
		// A chat at low Variety keeps its scenes close, so draws nothing.
		drawn := strings.TrimSpace(variety["low"])
		switch {
		case idea != "":
			drawn = "What this picture shows, which the prompt keeps to: " + idea + "\nDrawn choices for this picture: " + brief.open[i].Look
		case brief.open != nil:
			drawn = "Drawn choices for this picture: " + brief.open[i].Choices
		}
		messages[i] = written(a, prompts.Lines(sceneInstruction, brief.guide, brief.steering, brief.people, drawn), brief.request)
	}
	return s.eachPrompt(ctx, a, model, messages, func(i int, prompt, model string) {
		progressed()
		wrote(i, prompt, model)
	})
}

// writeScenes replaces the shared prompt of a generate call asking for scenes with a prompt for
// each scene.
func (s *service) writeScenes(ctx context.Context, a store.Account, c Conversation, arguments json.RawMessage, scenes int) (json.RawMessage, error) {
	if scenes < 1 {
		return arguments, nil
	}
	brief, err := s.sceneBrief(ctx, a, c, arguments, scenes)
	if err != nil {
		return nil, err
	}
	list := make([]string, scenes)
	if err := s.eachScene(ctx, a, c, brief, scenes, func(i int, prompt, model string) {
		wrote(ctx, brief.request, prompt, store.StepWritten, model)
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

// A sceneBrief is what the writers of a generate call's scenes are told.
type sceneBrief struct {
	// request is what every scene shares, and guide, steering and people the blocks each writer reads.
	request, guide, steering, people string
	// unwanted is why Taste rules out a text, or "".
	unwanted func(text string) string
	// open is what is drawn for each scene, or nil for a chat at low Variety.
	open []prompts.Open
}

// sceneBrief gathers what the writers of a generate call's scenes are told, each writing one alone
// with its own drawn choices, as Dream writes its ideas.
func (s *service) sceneBrief(ctx context.Context, a store.Account, c Conversation, arguments json.RawMessage, scenes int) (brief sceneBrief, err error) {
	var args struct {
		Prompt     string
		Characters []string
	}
	if err := json.Unmarshal(arguments, &args); err != nil {
		return brief, err
	}
	if scenes > maxPrompts {
		return brief, errors.New("Ask for at most 100 scenes at a time")
	}
	if strings.TrimSpace(args.Prompt) == "" {
		return brief, errors.New("Give what every scene shares in prompt")
	}
	brief.request = args.Prompt
	if brief.steering, brief.unwanted, err = s.writing(ctx, a.ID, "chats"); err != nil {
		return brief, err
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, arguments)
	if err != nil {
		return brief, plugin.ToolError{Message: plugin.ToolRefusal(err)}
	}
	if catalogue, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
		guides, err := s.guides(ctx, a, catalogue, model)
		if err != nil {
			return brief, err
		}
		if len(guides) > 0 {
			brief.guide = prompts.Guide(model, guides)
		}
	}
	if len(args.Characters) > 0 {
		saved, err := s.Store.Characters(ctx, a.ID)
		if err != nil {
			return brief, err
		}
		saved = slices.DeleteFunc(saved, func(c store.Character) bool {
			return !slices.ContainsFunc(args.Characters, func(name string) bool { return strings.EqualFold(c.Name, strings.TrimSpace(name)) })
		})
		if len(saved) > 0 {
			brief.people = "Every picture shows these people. Studio puts their descriptions before your prompt, so refer to them by a few words of their look, never by name, and describe nobody else in their place:\n" + described(saved)
		}
	}
	if c.Variety == "low" {
		return brief, nil
	}
	rng := seeded()
	brief.open, err = prompts.OpenCues(rng, args.Prompt, scenes, func(n int) ([]prompts.Scene, error) { return s.scenes(ctx, a.ID, rng, n) }, varietyAxes(c.Variety)...)
	return brief, err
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
