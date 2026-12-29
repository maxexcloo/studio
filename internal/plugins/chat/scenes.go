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

	"github.com/maxexcloo/studio/internal/assistant"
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

// sceneInstruction is the same for every picture of a call, so providers cache it. What is one
// picture's own goes last in the user message (sceneBrief.ask), as writers answering without
// reasoning follow that message and pass over an idea set among instructions.
var sceneInstruction = prompts.Lines(`Write one visual generation prompt for one picture or clip, alone or of a series, from the user message. Keep all the person asks for in it and never add anything they rule out. Where the message ends with what this picture shows, write the prompt of exactly that, changing none of it: name its subject, action, place and things in the first sentence. Keep to the chat's standing instructions wherever they say who or what is shown, the style, the place or what to leave out. Make anything general particular, but give nobody a job or trade unless what is asked for is about work. A number of pictures asked for is the whole series', never what one shows, and so are people named in the plural or by several looks or nationalities, as in "varied A, B and C women": show one of them, alone, unless a couple or group is asked for or what this picture shows has more. Drawn choices only fill what is left open: take the options that suit it best and leave out any that clash.`,
	prompts.Hint, prompts.Craft, prompts.JSON(`{"prompt": "<prompt>"}`))

// planInstruction asks for every picture's idea at once, as writers that each see one picture all
// settle on the same first idea, and the same person. It asks for spare ones, so Studio leaves out
// those like recent work (prompts.LeastAlike): a writer shown that work to avoid copies it.
//
// It names no kinds of thing to tell apart, as a list that led with jobs had every batch show trades
// nobody asked for, and varies who is shown only where nothing says who they are.
const planInstruction = `Name %d ideas for pictures or clips of what the person asks for (the user message), each showing one. Only some will be made, so give that many whatever number they ask for. Another writer turns each into a prompt without seeing the rest. Every idea keeps all they ask for, there and in the chat's standing instructions, and nothing they rule out. In at most 20 words, say who or what it shows, what they are doing and where, in particular words rather than general ones. Set each where that really happens.
Make every idea distinct within what the request and standing instructions ask for: wherever they leave it open, each has a subject, moment, setting and action of its own. Whatever they settle, such as who is shown, the style or the place, stays so in every idea. People named in the plural or by several looks or nationalities, as in "varied A, B and C women", are the whole series': give each idea one of them, alone, and share them out across the ideas, unless a couple, a group or people together are asked for. Give nobody a job or trade unless what is asked for is about work.
Only where it is for people, and the request, the standing instructions and the person's taste all leave completely open who they are, make each a different adult, varying age, gender, build, skin tone, hair and clothes as is natural to the request. Where any of them says who to show, keep to it. Where it is for an animal, thing, place or event, add nobody who isn't part of it: a match has its players, but dogs need nobody. Anyone shown is an adult unless they ask otherwise.`

// mostSpares is the most ideas a plan is asked for beyond one for each picture.
const mostSpares = 12

// spareIdeas is how many more ideas than pictures a plan of n is asked for: half as many again.
func spareIdeas(n int) int { return min(mostSpares, max(2, (n+1)/2)) }

var skeletonInstruction = prompts.Lines(`Most of the person's recent visual generation prompts share the same words at the start or end, so their results come out alike. Rewrite the prompt (the user message) so it no longer opens or ends with the words named below: keep every subject, detail, style and look it describes, and change only the wording and order.`,
	prompts.Craft, prompts.JSON(`{"prompt": "<prompt>"}`))

// scenePrompt is a writer's reply.
type scenePrompt struct{ Prompt string }

// eachPrompt has the chat's model write a prompt for each of messages, one writer call each, so no prompt sees the
// others and none takes on their sentence skeleton. missed is why the prompt at i should be written
// again, once, though it could be used, or "". wrote takes each as it comes, with the model that wrote it, from several calls at once. One that
// can't be written keeps those not begun from being asked for.
func (s *service) eachPrompt(ctx context.Context, a store.Account, model string, messages [][]radiance.ChatMessage, missed func(i int, prompt string) string, wrote func(i int, prompt, model string)) error {
	ctx = radiance.WithPrompts(radiance.WithJob(ctx, "chat-prompts"), 1)
	_, unwanted, err := s.Writing(ctx, a.ID, "chats")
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
			reply, err := assistant.WriteAs(ctx, s.Service, a, model, messages[i], func(reply *scenePrompt) string {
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
			if why := missed(i, reply.Prompt); why != "" {
				// A call of its own, as Write logs why a reply fails and this names the idea. The first
				// prompt stands where it brings no better one.
				was, _ := json.Marshal(map[string]string{"prompt": reply.Prompt})
				asked := append(slices.Clone(messages[i]), radiance.ChatMessage{Role: "assistant", Content: string(was)},
					radiance.ChatMessage{Role: "user", Content: why + " Reply again with only the JSON object asked for."})
				better, err := assistant.WriteAs(ctx, s.Service, a, model, asked, func(reply *scenePrompt) string {
					if reply.Prompt = strings.TrimSpace(reply.Prompt); reply.Prompt == "" {
						return `Your reply's "prompt" was empty.`
					}
					return unwanted(reply.Prompt)
				})
				if ctx.Err() != nil {
					return context.Cause(ctx)
				}
				if err == nil {
					reply = better
				}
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
// two alike. Of the usable ideas, neither given twice nor naming what Taste never includes, it keeps
// those least like the account's latest work and one another. A picture left without one has "".
func (s *service) ideas(ctx context.Context, a store.Account, model string, brief sceneBrief) (plan scenePlan, err error) {
	n := len(brief.open)
	asked := n + spareIdeas(n)
	titles, err := s.lately(ctx, a.ID)
	if err != nil {
		return plan, err
	}
	suggested := make([]string, n)
	for i, open := range brief.open {
		suggested[i] = open.Suggested
	}
	hints := ""
	if strings.Join(suggested, "") != "" {
		hints = prompts.Lines(prompts.Hint, "Suggestions drawn for the first ideas, in order: use one only where it suits the request, and leave out the rest:\n"+prompts.Numbered(suggested))
	}
	instruction := prompts.Lines(fmt.Sprintf(planInstruction, asked), prompts.JSON(`{"ideas": ["<idea>"]}`), brief.steering, brief.people, hints)
	ctx, writers := radiance.WithWriters(radiance.WithPrompts(radiance.WithJob(ctx, "chat-plan"), asked))
	reply, err := assistant.WriteAs(ctx, s.Service, a, model, assistant.Written(a, instruction, brief.asked()),
		func(*struct{ Ideas []string }) string { return "" })
	if err != nil {
		return plan, err
	}
	plan = scenePlan{ideas: make([]string, n), model: writers.Last(), given: len(reply.Ideas)}
	// at is the position each usable idea was given at, which is that of its suggestion.
	var usable []string
	var at []int
	for i, idea := range reply.Ideas[:min(asked, len(reply.Ideas))] {
		idea = strings.Join(strings.Fields(idea), " ")
		if idea != "" && brief.unwanted(idea) == "" && !slices.ContainsFunc(usable, func(other string) bool { return strings.EqualFold(idea, other) }) {
			usable, at = append(usable, idea), append(at, i)
		} else {
			plan.dropped++
		}
	}
	picked := prompts.LeastAlike(usable, titles, brief.settled(), n)
	plan.spare = len(usable) - len(picked)
	// An idea keeps the choices it was suggested with, and the other pictures share out the rest.
	rest := slices.Clone(brief.open)
	for _, p := range slices.Backward(picked) {
		if at[p] < n {
			rest = slices.Delete(rest, at[p], at[p]+1)
		}
	}
	for i := range n {
		if i < len(picked) {
			plan.ideas[i] = usable[picked[i]]
			if from := at[picked[i]]; from < n {
				plan.open = append(plan.open, brief.open[from])
				continue
			}
		}
		plan.open = append(plan.open, rest[0])
		rest = rest[1:]
	}
	return plan, nil
}

// A scenePlan is the idea named for each of a brief's pictures, "" for one without.
type scenePlan struct {
	ideas []string
	// open is what is drawn for each picture, in the order of ideas.
	open []prompts.Open
	// model named them; given is how many it gave, dropped how many of those asked for can't be used,
	// and spare how many can but were left out.
	model                 string
	given, dropped, spare int
}

// eachScene has a prompt written for each of a brief's pictures (eachPrompt), from an idea of its own
// where there are several, and shows on the conversation how many are. Without its idea, a picture is
// written from the choices drawn for it. One whose prompt plainly passes over its idea is asked for once
// more. The steps from the request to each prompt are kept for its Prompt History.
func (s *service) eachScene(ctx context.Context, a store.Account, c Conversation, brief sceneBrief, scenes int, add func(i int, prompt string)) error {
	progressed := s.progress(a, c, scenes)
	ctx, model := s.writerModel(ctx, a, c.Model)
	plan := scenePlan{ideas: make([]string, scenes)}
	if len(brief.open) > 1 {
		if named, err := s.ideas(ctx, a, model, brief); err == nil {
			plan, brief.open = named, named.open
		} else if ctx.Err() == nil {
			slog.Warn("Chat could not name an idea for each picture", "conversation", c.ID, "error", err)
		}
	}
	// A chat at low Variety keeps its scenes close, so draws nothing.
	alike := ""
	if brief.open == nil {
		alike = strings.TrimSpace(radiance.Variety["low"])
	}
	instruction := prompts.Lines(sceneInstruction, brief.guide, brief.steering, brief.people, alike)
	messages := make([][]radiance.ChatMessage, scenes)
	for i, idea := range plan.ideas {
		messages[i] = assistant.Written(a, instruction, brief.ask(i, idea))
	}
	var again atomic.Int32
	err := s.eachPrompt(ctx, a, model, messages, func(i int, prompt string) string {
		idea := plan.ideas[i]
		if prompts.TakesUp(prompt, idea, brief.settled()) {
			return ""
		}
		again.Add(1)
		return "Your prompt passes over what this picture shows. Write it again so it plainly shows this: " + idea + "."
	}, func(i int, prompt, model string) {
		from := brief.request
		if idea := plan.ideas[i]; idea != "" {
			wrote(ctx, from, idea, store.StepIdea, plan.model)
			from = idea
		}
		wrote(ctx, from, prompt, store.StepWritten, model)
		progressed()
		add(i, prompt)
	})
	if len(brief.open) > 1 {
		slog.Info("Chat wrote pictures from a plan", "conversation", c.ID, "pictures", scenes, "ideas", plan.given, "dropped", plan.dropped, "spare", plan.spare, "askedAgain", again.Load())
	}
	return err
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
	if err := s.eachScene(ctx, a, c, brief, scenes, func(i int, prompt string) { list[i] = prompt }); err != nil {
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
	// guides are guide's own texts, which the pictures' prompts are written to.
	guides []string
	// standing is the chat's standing instructions, which settle what the request leaves out.
	standing string
	// unwanted is why Taste rules out a text, or "".
	unwanted func(text string) string
	// open is what is drawn for each scene, or nil for a chat at low Variety.
	open []prompts.Open
}

// asked is what the person asks for: the request, then the chat's standing instructions. Both go in the
// user message, which writers follow over their instructions.
func (b sceneBrief) asked() string {
	if b.standing == "" {
		return b.request
	}
	return b.request + "\nThe person's standing instructions for this chat, which hold for every picture unless the request says otherwise. " +
		"Keep to what they say of what is shown and how it looks, and pass over what is only about the chat, such as models, replies or numbers of results:\n" + b.standing
}

// settled is the words of what the person asks for, which any picture may have, so they tell none apart.
func (b sceneBrief) settled() string { return b.request + "\n" + b.standing }

// ask is the user message the writer of the picture at i answers: what the person asks for, then what is this
// picture's own, its idea last.
func (b sceneBrief) ask(i int, idea string) string {
	if b.open == nil {
		return b.asked()
	}
	drawn := b.open[i].Choices
	if idea != "" {
		drawn = b.open[i].Look
	}
	parts := []string{"What the person asks for, all of which the prompt keeps: " + b.asked()}
	if drawn != "" {
		parts = append(parts, "Drawn choices for this picture: "+drawn)
	}
	if idea != "" {
		parts = append(parts, "What this picture shows, which the prompt is written from: "+idea)
	}
	return strings.Join(parts, "\n")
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
	brief.request, brief.standing = args.Prompt, strings.TrimSpace(c.Instructions)
	if brief.steering, brief.unwanted, err = s.Writing(ctx, a.ID, "chats"); err != nil {
		return brief, err
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, arguments)
	if err != nil {
		return brief, plugin.ToolError{Message: plugin.ToolRefusal(err)}
	}
	if catalogue, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
		if brief.guides, err = s.Guides(ctx, a, catalogue, model); err != nil {
			return brief, err
		}
		brief.guide = prompts.Guide(model, brief.guides)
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
			brief.people = "Every picture shows these people. Studio puts their descriptions before your prompt, so refer to them by a few words of their look, never by name, and describe nobody else in their place:\n" + assistant.Described(saved)
		}
	}
	if c.Variety == "low" {
		return brief, nil
	}
	recent, avoid, err := s.KeptApart(ctx, a.ID)
	if err != nil {
		return brief, err
	}
	brief.open = prompts.OpenCues(assistant.Seeded(), brief.request, brief.standing, len(args.Characters) > 0, scenes, recent, avoid, varietyAxes(c.Variety)...)
	return brief, nil
}

// sharing gives a generate call for scenes that came without a prompt the person's own latest words
// as what every scene shares, as some models leave it empty.
func sharing(arguments json.RawMessage, scenes int, latest string) json.RawMessage {
	var args map[string]json.RawMessage
	if scenes < 1 || strings.TrimSpace(latest) == "" || json.Unmarshal(arguments, &args) != nil ||
		strings.TrimSpace(strings.Join(generatePrompts(string(arguments)), "")) != "" {
		return arguments
	}
	args["prompt"], _ = json.Marshal(latest)
	delete(args, "prompts")
	out, err := json.Marshal(args)
	if err != nil {
		return arguments
	}
	return out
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
	pool := append(before[max(0, len(before)-lookedBack):len(before):len(before)], generatePrompts(arguments)...)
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
		messages[i] = assistant.Written(a, skeletonInstruction+"\nShared words: \""+strings.Join(positions[p], `" and "`)+`"`, list[p])
	}
	if err := s.eachPrompt(ctx, a, model, messages, func(int, string) string { return "" }, func(i int, prompt, model string) {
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
