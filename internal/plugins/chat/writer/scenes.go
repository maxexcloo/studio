package writer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"golang.org/x/sync/errgroup"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// MaxPrompts is how many prompts one generate call queues.
const MaxPrompts = 100

// promptWriters is how many of a call's prompts are written at once, each by its own writer call.
const promptWriters = 12

// ErrScenes tells the model Studio could not write a batch's scenes, so it writes them itself.
var ErrScenes = errors.New("Studio could not write these scenes; write each prompt yourself in prompts")

// sceneInstruction is the same for every picture of a call, so providers cache it. What is one
// picture's own goes last in the user message (SceneBrief.ask), as writers answering without
// reasoning follow that message and pass over an idea set among instructions.
var sceneInstruction = prompts.Lines(`Write one visual generation prompt for one picture or clip, alone or of a series, from the user message. Keep all the person asks for in it and never add anything they rule out. Where the message ends with what this picture shows, write the prompt of exactly that, changing none of it: name its subject, action, place and things in the first sentence. Open on this picture's own most telling subject, action or detail, never on a stock mention of the camera or medium that would open any other picture as well, unless the model's prompting guide asks for another opening. Keep to the chat's standing instructions wherever they say who or what is shown, the style, the place or what to leave out. Make anything general particular, but give nobody a job or trade unless what is asked for is about work. A number of pictures asked for is the whole series', never what one shows, and so are people named in the plural or by several looks or nationalities, as in "varied A, B and C women": show one of them, alone, unless a couple or group is asked for or what this picture shows has more.`,
	prompts.Craft, prompts.JSON(`{"prompt": "<prompt>"}`))

// What a series' ideas are (package ideas). It names the sides of a picture that may differ but nothing to
// put there, as a list that led with jobs had every batch show trades nobody asked for, and varies who is
// shown only where nothing says who they are.
const (
	seriesGoal = `Each idea is one picture or clip of those the person asks for: who or what it shows, what they are doing and where. Keep to the chat's standing instructions in every idea. A number of pictures asked for is the whole series', never what one shows, and so are people named in the plural or by several looks or nationalities: give each idea one of them, alone, and share them out across the ideas, unless people together are asked for. Only where the request, the standing instructions and the person's taste all leave completely open who is shown, make each a different adult. Give nobody a job or trade unless what is asked for is about work, and add nobody to what is about an animal, a thing or a place. Wherever the request and the standing instructions leave them open, the ideas also differ in setting, staging, clothing, props, framing and composition, and visual approach, each as its own idea calls for and none added for its own sake.`
	// freeLook is for a chat at high Variety.
	freeLook = ` Wherever they leave it open, the ideas differ in medium, color and light too.`
)

// scenePrompt is a writer's reply.
type scenePrompt struct {
	Prompt string
	// fit is set for one that only lacks what Taste always includes, which can be added (completed).
	fit bool
}

func (p scenePrompt) Usable() bool { return p.fit }

// completed is a prompt a writer of Chat's wrote with what Taste always includes added where it still lacks
// it, as generation refuses it otherwise, which its Prompt History shows.
func completed(ctx context.Context, always taste.Steering, prompt string) string {
	whole := always.Complete(prompt)
	Wrote(ctx, prompt, whole, store.PromptStep{Step: store.StepTaste})
	return whole
}

// eachPrompt has the chat's model write a prompt for each of messages, one writer call each, so no prompt sees the
// others and none takes on their sentence skeleton. missed is why the prompt at i should be written
// again, once, though it could be used, or "". wrote takes each as it comes, with the model that wrote it, from several calls at once. One that
// can't be written keeps those not begun from being asked for.
func (s *Service) eachPrompt(ctx context.Context, a store.Account, model string, messages [][]radiance.ChatMessage, missed func(i int, prompt string) string, wrote func(i int, prompt, model string)) error {
	ctx = radiance.WithPrompts(radiance.WithJob(ctx, "chat-prompts"), 1)
	_, unwanted, err := s.Writing(ctx, a.ID, "chats")
	if err != nil {
		return err
	}
	always, err := s.Always(ctx, a.ID, "chats")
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
				never, lacking := unwanted(reply.Prompt), always.Lacking(reply.Prompt)
				reply.fit = never == ""
				return strings.TrimSpace(never + " " + lacking)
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
func (s *Service) progress(a store.Account, c wire.Conversation, total int) func() {
	var mu sync.Mutex
	done := 0
	s.shows.Wait(a.ID, c.ID, WritingPrompts(done, total))
	return func() {
		mu.Lock()
		defer mu.Unlock()
		done++
		s.shows.Wait(a.ID, c.ID, WritingPrompts(done, total))
	}
}

// ideas chooses what each of n pictures of a brief shows, all in one call so no two are alike. Where
// fewer can be used it asks once more, apart from those it has.
func (s *Service) ideas(ctx context.Context, a store.Account, model string, brief SceneBrief, n int) (ideas.Plan, error) {
	compiler := s.IdeasBy(ctx, a, model)
	plan, err := compiler.Choose(ctx, brief.wanted, n)
	if short := n - len(plan.Ideas); err == nil && short > 0 && !plan.Listed {
		brief.wanted.Beside = append(brief.wanted.Beside, plan.Ideas...)
		more, err := compiler.Choose(ctx, brief.wanted, short)
		if err != nil {
			slog.Warn("Chat could not name an idea for each picture", "short", short, "error", err)
		}
		plan.Ideas, plan.Given = append(plan.Ideas, more.Ideas...), plan.Given+more.Given
	}
	return plan, err
}

// EachScene has a prompt written for each of a brief's pictures (eachPrompt), from an idea of its own
// unless the chat is at low Variety, and shows on the conversation how many are. Pictures beyond the
// ideas, as of a request that lists fewer things, are other takes of them. One whose prompt plainly
// passes over its idea is asked for once more. The steps from the request to each prompt are kept for
// its Prompt History.
func (s *Service) EachScene(ctx context.Context, a store.Account, c wire.Conversation, brief SceneBrief, scenes int, add func(i int, prompt string)) error {
	progressed := s.progress(a, c, scenes)
	ctx, model := s.writerModel(ctx, a, c.Model)
	alike, plan := strings.TrimSpace(radiance.Variety["low"]), ideas.Plan{}
	if c.Variety != "low" {
		alike = ""
		var err error
		if plan, err = s.ideas(ctx, a, model, brief, scenes); err != nil {
			return err
		}
	}
	instruction := prompts.Lines(sceneInstruction, brief.guide, brief.steering, brief.people, alike)
	messages, shown := make([][]radiance.ChatMessage, scenes), make([]string, scenes)
	for i := range scenes {
		take := 0
		if n := len(plan.Ideas); n > 0 {
			shown[i], take = plan.Ideas[i%n], i/n
		}
		messages[i] = assistant.Written(a, instruction, brief.ask(shown[i], take))
	}
	var again atomic.Int32
	err := s.eachPrompt(ctx, a, model, messages, func(i int, prompt string) string {
		if prompts.TakesUp(prompt, shown[i], brief.asked()) {
			return ""
		}
		again.Add(1)
		return "Your prompt passes over what this picture shows. Write it again so it plainly shows this: " + shown[i] + "."
	}, func(i int, prompt, model string) {
		from := brief.request
		if idea := shown[i]; idea != "" {
			Wrote(ctx, from, idea, store.PromptStep{Step: store.StepIdea, Model: plan.Writer, Detail: plan.Detail()})
			from = idea
		}
		Wrote(ctx, from, prompt, store.PromptStep{Step: store.StepWritten, Model: model, Detail: brief.guideName})
		progressed()
		add(i, completed(ctx, brief.always, prompt))
	})
	slog.Info("Chat wrote pictures from ideas", "conversation", c.ID, "pictures", scenes, "given", plan.Given, "kept", len(plan.Ideas), "listed", plan.Listed, "askedAgain", again.Load())
	return err
}

// writeScenes replaces the shared prompt of a generate call asking for scenes with a prompt for
// each scene.
func (s *Service) writeScenes(ctx context.Context, a store.Account, c wire.Conversation, arguments json.RawMessage, scenes int) (json.RawMessage, error) {
	if scenes < 1 {
		return arguments, nil
	}
	brief, err := s.SceneBrief(ctx, a, c, arguments, scenes)
	if err != nil {
		return nil, err
	}
	list := make([]string, scenes)
	if err := s.EachScene(ctx, a, c, brief, scenes, func(i int, prompt string) { list[i] = prompt }); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrScenes, err)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &raw); err != nil {
		return nil, err
	}
	// Titles name prompts the call gave, which scenes replace.
	delete(raw, "titles")
	return WithPrompts(raw, list)
}

// A SceneBrief is what the writers of a generate call's scenes are told.
type SceneBrief struct {
	// request is what every scene shares, and guide, steering and people the blocks each writer reads.
	request, guide, steering, people string
	// guides are guide's own texts, which the pictures' prompts are written to, and guideName its name
	// and version.
	Guides    []string
	guideName string
	// standing is the chat's standing instructions, which settle what the request leaves out.
	standing string
	// unwanted is why Taste rules out a text, or "".
	unwanted func(text string) string
	// always is the steering whose Always words every prompt ends up with (completed).
	always taste.Steering
	// wanted is what their ideas are asked for with, unless the chat is at low Variety.
	wanted ideas.Brief
}

// asked is what the person asks for: the request, then the chat's standing instructions. Both go in the
// user message, which writers follow over their instructions.
func (b SceneBrief) asked() string {
	if b.standing == "" {
		return b.request
	}
	return b.request + "\nThe person's standing instructions for this chat, which hold for every picture unless the request says otherwise. " +
		"Keep to what they say of what is shown and how it looks, and pass over what is only about the chat, such as models, replies or numbers of results:\n" + b.standing
}

// ask is the user message a picture's writer answers: what the person asks for, then the idea it shows
// last. take counts the pictures already made of that idea.
func (b SceneBrief) ask(idea string, take int) string {
	if idea == "" {
		return b.asked()
	}
	parts := []string{"What the person asks for, all of which the prompt keeps: " + b.asked()}
	if take > 0 {
		parts = append(parts, fmt.Sprintf("%d other picture(s) show the same idea, so give this one a moment, framing and light of its own.", take))
	}
	return strings.Join(append(parts, "What this picture shows, which the prompt is written from: "+idea), "\n")
}

// SceneBrief gathers what the writers of a generate call's scenes are told, each writing one alone,
// and what their ideas are asked for with.
func (s *Service) SceneBrief(ctx context.Context, a store.Account, c wire.Conversation, arguments json.RawMessage, scenes int) (brief SceneBrief, err error) {
	var args struct {
		Prompt     string
		Characters []string
	}
	if err := json.Unmarshal(arguments, &args); err != nil {
		return brief, err
	}
	if scenes > MaxPrompts {
		return brief, errors.New("Ask for at most 100 scenes at a time")
	}
	if strings.TrimSpace(args.Prompt) == "" {
		return brief, errors.New("Give what every scene shares in prompt")
	}
	brief.request, brief.standing = args.Prompt, strings.TrimSpace(c.Instructions)
	if brief.steering, brief.unwanted, err = s.Writing(ctx, a.ID, "chats"); err != nil {
		return brief, err
	}
	if brief.always, err = s.Always(ctx, a.ID, "chats"); err != nil {
		return brief, err
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, arguments)
	if err != nil {
		return brief, plugin.ToolError{Message: plugin.ToolRefusal(err)}
	}
	if catalogue, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
		if brief.Guides, err = s.Guides(ctx, a, catalogue, model); err != nil {
			return brief, err
		}
		brief.guide = prompts.Guide(model, brief.Guides)
		if brief.guideName, err = library.GuideName(ctx, s.Store, a, radiance.Kin(catalogue, model)); err != nil {
			return brief, err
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
			brief.people = "Every picture shows these people. Studio puts their descriptions before your prompt, so refer to them by a few words of their look, never by name, and describe nobody else in their place:\n" + assistant.Described(saved)
		}
	}
	if c.Variety == "low" {
		return brief, nil
	}
	if brief.wanted, err = s.IdeasBrief(ctx, a, "chats", s.ModelCard(ctx, a, model).Kind); err != nil {
		return brief, err
	}
	brief.wanted.Request, brief.wanted.Context, brief.wanted.Goal = brief.asked(), brief.people, seriesGoal
	brief.wanted.Model, brief.wanted.Guide = model, brief.guide
	if c.Variety == "high" {
		brief.wanted.Goal += freeLook
	}
	return brief, nil
}

// Sharing gives a generate call for scenes that came without a prompt the person's own latest words
// as what every scene shares, as some models leave it empty.
func Sharing(arguments json.RawMessage, scenes int, latest string) json.RawMessage {
	var args map[string]json.RawMessage
	if scenes < 1 || strings.TrimSpace(latest) == "" || json.Unmarshal(arguments, &args) != nil ||
		strings.TrimSpace(strings.Join(GeneratePrompts(string(arguments)), "")) != "" {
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

// WithPrompts are a generate call's arguments queueing these prompts.
func WithPrompts(args map[string]json.RawMessage, list []string) (json.RawMessage, error) {
	delete(args, "prompt")
	args["prompts"], _ = json.Marshal(list)
	return json.Marshal(args)
}

// WritingPrompts says a generate call's prompts are being written, with how many are done, of total
// where that is known.
func WritingPrompts(done, total int) string {
	switch {
	case total > 1:
		return fmt.Sprintf("Writing prompts · %d of %d", done, total)
	case done > 0 && total == 0:
		return fmt.Sprintf("Writing prompts · %d done", done)
	}
	return "Writing prompts"
}
