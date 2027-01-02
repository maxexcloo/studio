// Package ideas is how Studio comes up with what to make, shared by Dream, Chat, the composer,
// Animate, storyboards and MCP: a Brief of what is asked for, the person's own taste and their recent
// work goes to a text model for several times the ideas needed (Ideate), Studio keeps those furthest
// from recent work and one another (Select), each is written in its model's own form (Realise) and
// checked, and every step is kept for Prompt History (Plan.Step).
//
// It holds no places, subjects, looks, stories or camera moves of its own, and draws none for a
// writer: freshness comes from which of the person's own things a call is shown, from the digest of
// what their recent work overuses, and from the choice among ideas. A step that falls back or fails
// says so in the plan's Lost, never silently.
//
// What Dream makes with nobody asking is written here too: a new idea (Fresh), a picture from one the person
// saved (Saved) and a character (NewPerson).
package ideas

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// perIdea is how many ideas a plan asks for each one kept: enough that the first answers a model gives
// everyone can go, few enough to name in one reply. leastAsked is the fewest asked for: on live, the best of six
// ideas was about 16% further from recent work than the best of three, and nine only a little further still.
// mostAsked bounds a large batch's reply.
const (
	perIdea    = 3
	leastAsked = 6
	mostAsked  = 120
)

// What a brief shows of the person's work: enough to see what recurs, each cut to its gist.
const (
	shownRecent = 40
	shownLikes  = 6
	gist        = 240
	ideaRunes   = 400
)

// Ask sends messages to the text model a surface writes with.
type Ask func(ctx context.Context, messages []radiance.ChatMessage) (string, error)

// Compiler runs the pipeline with a surface's own text model and Studio's embedding model.
type Compiler struct {
	Ask Ask
	// Embed embeds texts with Embedder; nil without an embedding model, when ideas are compared by words.
	Embed    func(ctx context.Context, texts []string) ([][]float64, error)
	Embedder string
	// Background says Embed waits its turn behind other work, so what it runs out of time for holds back
	// only other background calls.
	Background bool
	// Memory keeps digests and embeddings between calls; nil keeps none.
	Memory *Memory
}

// Brief is what ideas are wanted for.
type Brief struct {
	Account int64
	// Kind is image or video, "" for either, and Model the generation model they are for.
	Kind, Model string
	// Goal is what each idea is and what it keeps, in the surface's words. Request is what the person
	// asked for, or the prompt they start from, and Context where it came from, both as data.
	Goal, Request, Context string
	// Opens is what every idea starts from, as data, such as the picture a clip opens on. The ideas are
	// then of what happens there, never of somewhere or someone else.
	Opens string
	// Source is the prompt the ideas vary, "" when they start from none: ideas keep what of it the goal
	// says, and its finished prompts compare by what they change.
	Source string
	// Rules are what a finished prompt keeps to beyond the model's guide, in the surface's words.
	Rules string
	// Whole says every idea carries out all of the request, so what it lists is never shared out among them.
	Whole bool
	// Most lets a request that says how many it wants have that many, up to Most; 0 keeps to the count
	// asked for.
	Most int
	// About is what the Library says of the model and its LoRAs, and Guide the model's prompting guide,
	// which each prompt is written to. Ideas for a video see the guide too, as it says what its model can
	// move.
	About, Guide string
	// Taste are the person's taste lines and notes, and Likes prompts and captions they liked, each a
	// draw of their own.
	Taste, Likes []string
	// Towards and Away are what stands for each theme of the work they like and of what they turn down
	// (Taste's captions). Only the choice among ideas reads them, by meaning; Taste names the themes to
	// the writers.
	Towards, Away []string
	// Recent are the prompts of their latest work, newest first, and Beside other texts ideas keep
	// apart from, such as those a menu already showed.
	Recent, Beside []string
	// Clips are the prompts of the clips among that work. Ideas of what happens in a clip are kept apart
	// from what happened in those (motion.Brief.Ideas), as a picture tells no event.
	Clips []string
	// Images are pictures the ideas start from, for a model that reads them.
	Images []string
	// Explicit lets ideas be as explicit as what is asked for.
	Explicit bool
	// Unwanted is why a text can't be used, or ""; Check is that for a finished prompt, Unwanted alone
	// when nil.
	Unwanted, Check func(text string) string
	// Prefer is what a finished prompt would better be, or "": one still short of it after a second try
	// is used, and its step says so.
	Prefer func(text string) string
}

// Plan is what a brief's ideas came to.
type Plan struct {
	// Ideas are those kept, in the order they were named. Fewer than asked for means no more could be used.
	Ideas []string
	// Given is how many the model named, and Writer the text model that did.
	Given  int
	Writer string
	// Listed says the request itself listed what to make, so nothing was chosen.
	Listed bool
	// Overused is the digest of recent work ideas were steered from.
	Overused []string
	// Compared is how they were compared: the embedding model, or "" for by words.
	Compared string
	// Lost are the steps that fell back or failed, for people to read.
	Lost []string
}

// ByMeaning is how Detail says that an embedding model compared the ideas.
const ByMeaning = "compared by meaning"

// Detail says how the ideas were chosen and what was lost, for Prompt History.
func (p Plan) Detail() string {
	var parts []string
	switch {
	case p.Listed:
		parts = append(parts, "As the request listed them")
	case p.Given > len(p.Ideas) && p.Compared != "":
		parts = append(parts, fmt.Sprintf("Kept %d of %d ideas, "+ByMeaning+" with %s", len(p.Ideas), p.Given, modelnames.FromID(p.Compared)))
	case p.Given > len(p.Ideas):
		parts = append(parts, fmt.Sprintf("Kept %d of %d ideas, compared by words", len(p.Ideas), p.Given))
	}
	return strings.Join(append(parts, p.Lost...), " · ")
}

// Step is the idea at i as a step of Prompt History.
func (p Plan) Step(i int) provenance.PromptStep {
	return provenance.PromptStep{Step: provenance.StepIdea, Model: p.Writer, Detail: p.Detail(), Prompt: p.Ideas[i]}
}

// named is a reply of Ideate. Notes let the model think before it names any.
type named struct {
	Notes  string
	Listed bool
	Count  int
	Ideas  []string
	usable bool
}

func (n named) Usable() bool { return n.usable }

// Choose names ideas for a brief and keeps the n furthest from recent work and one another.
func (c Compiler) Choose(ctx context.Context, b Brief, n int) (Plan, error) {
	named, err := c.Name(ctx, b, n)
	if err != nil {
		return Plan{}, err
	}
	return c.Keep(ctx, b, named), nil
}

// Candidates are the ideas a text model named for a brief, before any are chosen (Keep). It may be kept as JSON, and
// chosen from later.
type Candidates struct {
	// Plan is all but the ideas kept and how they were compared, or the whole of it where Ideas is empty.
	Plan Plan `json:"plan"`
	// Ideas are those to choose from, and Wanted how many to keep.
	Ideas  []string `json:"ideas,omitempty"`
	Wanted int      `json:"wanted,omitempty"`
}

// Name is Choose's first half: it names ideas for a brief, and leaves n to be chosen from them.
func (c Compiler) Name(ctx context.Context, b Brief, n int) (Candidates, error) {
	if c.Ask == nil {
		return Candidates{}, choosing.ErrNoModel
	}
	if n < 1 {
		return Candidates{}, nil
	}
	plan := Plan{}
	var lost string
	if plan.Overused, lost = c.Overused(ctx, b); lost != "" {
		plan.Lost = append(plan.Lost, lost)
	}
	asked := several(n)
	ctx = asking.WithJob(ctx, "ideas")
	var usable []string
	reply, by, err := asking.Write(asking.WithPrompts(ctx, asked), b.messages(asked, plan.Overused), c.Ask, func(reply *named) string {
		why := ""
		for _, idea := range reply.Ideas {
			idea = wording.Line(idea, ideaRunes)
			if idea == "" || slices.ContainsFunc(usable, func(other string) bool { return strings.EqualFold(idea, other) }) {
				continue
			}
			if ruled := b.unwanted(idea); ruled != "" {
				why = ruled
				continue
			}
			usable = append(usable, idea)
		}
		reply.usable = len(usable) > 0
		if b.Most > 0 && reply.Count > 0 {
			n = min(reply.Count, b.Most)
		}
		if len(usable) >= n || reply.Listed && !b.Whole && reply.usable {
			return ""
		}
		return strings.TrimSpace(fmt.Sprintf(`%d of the ideas in "ideas" can be used, and %d are needed; name others. `, len(usable), n) + why)
	})
	if err != nil {
		return Candidates{}, err
	}
	plan.Given, plan.Writer, plan.Listed = len(usable), by, reply.Listed && !b.Whole
	if plan.Listed {
		most := max(n, b.Most)
		if len(usable) > most {
			plan.Lost = append(plan.Lost, fmt.Sprintf("The first %d of the %d the request lists", most, len(usable)))
		}
		plan.Ideas = usable[:min(most, len(usable))]
		return Candidates{Plan: plan}, nil
	}
	if len(usable) <= n {
		if plan.Ideas = usable; len(usable) < n {
			plan.Lost = append(plan.Lost, fmt.Sprintf("Only %d of %d ideas could be used", len(usable), n))
		} else if asked > n {
			plan.Lost = append(plan.Lost, "No more ideas than needed could be used, so nothing was chosen")
		}
		return Candidates{Plan: plan}, nil
	}
	return Candidates{Plan: plan, Ideas: usable, Wanted: n}, nil
}

// Keep is Choose's second half: it keeps those of the named ideas furthest from the brief's recent work and one
// another, comparing them by meaning where the embedding model answers.
func (c Compiler) Keep(ctx context.Context, b Brief, named Candidates) Plan {
	plan := named.Plan
	if len(named.Ideas) == 0 {
		return plan
	}
	picked, compared, lost := c.Select(ctx, b, named.Ideas, named.Wanted)
	plan.Compared = compared
	// The plan named may be chosen from again.
	plan.Lost, plan.Ideas = slices.Clone(plan.Lost), nil
	if lost != "" {
		plan.Lost = append(plan.Lost, lost)
	}
	for _, i := range picked {
		plan.Ideas = append(plan.Ideas, named.Ideas[i])
	}
	return plan
}

// several is how many ideas are asked for to keep n.
func several(n int) int { return max(n, leastAsked, min(mostAsked, n*perIdea)) }

func (b Brief) unwanted(text string) string {
	if b.Unwanted == nil {
		return ""
	}
	return b.Unwanted(text)
}

// messages ask for asked ideas for the brief.
func (b Brief) messages(asked int, overused []string) []radiance.ChatMessage {
	what := map[string]string{"image": "a still picture, one moment in a single frame", "video": "a few seconds of moving footage in which something happens"}[b.Kind]
	guide := ""
	if b.Kind == "video" && b.Guide != "" {
		guide = "Its prompting guide, only for what it can show and move:\n" + b.Guide
	}
	particular, yours := "this person and this request", "the ideas are yours, for this person"
	if b.Opens != "" {
		particular, yours = "what the ideas start from and this request", "what happens next is yours to choose"
	}
	listed := `Where the request itself lists the separate things to make, name exactly those, in its order, and set "listed" to true.`
	if b.Whole {
		listed = `Every idea carries out the whole request; leave "listed" false.`
	}
	counted, count := "", ""
	if b.Most > 0 {
		counted, count = fmt.Sprintf(`Where the request says how many it wants, set "count" to that number and name %d times as many ideas; otherwise leave "count" at 0.`, perIdea), ` "count": 0,`
	}
	system := prompts.Lines(
		fmt.Sprintf("Name %d ideas for what the person asks for, each in at most 40 particular words. Another writer turns some of them into prompts, each alone, so each is complete without the others.", asked),
		prompts.Lines(b.Goal, line("Each idea is for ", what)),
		`Think first, briefly, in "notes": what is particular to `+particular+`, and which answers anyone would be given, to set aside.`,
		"Every idea keeps all the request settles, in its own register, from quiet to wild. Make them as unlike one another as that leaves room for, each something that would really happen there or in the world the request imagines. Anyone shown is an adult unless the request says otherwise.",
		listed,
		counted,
		prompts.Data("the request, what the ideas start from, the prompt to vary, its context, their taste and their liked and recent work"),
		b.About, guide, prompts.Content(b.Explicit), prompts.AmericanEnglish,
		prompts.JSON(`{"notes": "<your notes>", "listed": false,`+count+` "ideas": ["<idea>"]}`))
	var user []string
	add := func(heading string, lines []string, most int) {
		for i, text := range lines[:min(len(lines), most)] {
			if i == 0 {
				user = append(user, heading)
			}
			user = append(user, "- "+wording.Line(text, 2*gist))
		}
	}
	if text := taste.Taste(b.Taste); text != "" {
		user = append(user, text)
	}
	add("Work they liked, for their taste and never to repeat:", b.Likes, shownLikes)
	habits := "Their recent work overuses these, so go elsewhere wherever the request leaves it open, without mentioning them:"
	if b.Opens != "" {
		habits = "These keep happening in their recent clips, so have something else happen wherever the request leaves it open, without mentioning them:"
	}
	add(habits, overused, mostOverused)
	user = append(user, b.given()...)
	user = append(user, "The request: "+cmp.Or(strings.TrimSpace(b.Request), "(none: "+yours+")"))
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: strings.Join(user, "\n"), Images: b.Images}}
}

// given are the prompt the ideas vary, where the request came from and what the ideas start from, for any
// of its writers.
func (b Brief) given() (out []string) {
	if b.Source != "" {
		out = append(out, "The prompt to vary: "+b.Source)
	}
	if b.Context != "" {
		out = append(out, "Where it came from:\n"+b.Context)
	}
	if b.Opens != "" {
		out = append(out, "What every idea starts from, in its place and with who and what is there:\n"+b.Opens)
	}
	return out
}

func line(lead, text string) string {
	if text == "" {
		return ""
	}
	return lead + text + "."
}

// ErrDeferred is why background embeddings weren't made: they ran out of time waiting for their turn, which
// says nothing of whether the embedding model answers.
var ErrDeferred = errors.New("the embedding model was busy with other work")

// embedWait is how long embeddings someone waits for may take before ideas are compared by words. On live,
// a local image takes 10 to 15 seconds and the embedding model then loads in about 4, so 20 seconds could
// run out behind a single image. Background ones wait turnWait, long enough for their turn to come at the
// second look at the fleet and the model to load. For embedRest after embeddings that didn't come, ideas are
// compared by words at once where the model failed. Where it was only busy, background ones wait no more than
// glance, long enough for one look and a load: on live, room often came within seconds of a miss.
const (
	embedWait = 30 * time.Second
	turnWait  = radiance.FleetLook + 15*time.Second
	embedRest = 2 * time.Minute
	glance    = 10 * time.Second
)

// Why ideas had no embeddings.
const (
	silent = "The embedding model didn't answer"
	busy   = "The embedding model was busy with other work"
)

// vectors are unit embeddings of texts, or why there are none.
func (c Compiler) vectors(ctx context.Context, texts []string) ([][]float32, string) {
	if c.Embed == nil {
		return nil, "No embedding model is set"
	}
	out := make([][]float32, len(texts))
	var missing []string
	var at []int
	for i, text := range texts {
		if out[i] = c.Memory.vector(c.Embedder, text); out[i] == nil {
			missing, at = append(missing, text), append(at, i)
		}
	}
	if len(missing) == 0 {
		return out, ""
	}
	if c.Memory.resting() {
		return nil, silent
	}
	wait, deferred := embedWait, c.Background && c.Memory.deferring()
	switch {
	case deferred:
		wait = glance
	case c.Background:
		wait = turnWait
	}
	waiting, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	made, err := c.Embed(waiting, missing)
	if err == nil && len(made) != len(missing) {
		err = errors.New("wrong number of embeddings")
	}
	if errors.Is(err, ErrDeferred) {
		slog.Info("Ideas are compared by words, as the embedding model was busy with other work", "model", c.Embedder, "error", err)
		// A glance that misses doesn't start the rest again, or no later one would wait its full turn.
		if ctx.Err() == nil && !deferred {
			c.Memory.wait()
		}
		return nil, busy
	}
	if err != nil {
		slog.Warn("Ideas are compared by words, as the embedding model didn't answer", "model", c.Embedder, "error", err)
		if ctx.Err() == nil {
			c.Memory.rest()
		}
		return nil, silent
	}
	for i, vector := range made {
		out[at[i]] = items.Unit(vector)
		c.Memory.keep(c.Embedder, missing[i], out[at[i]])
	}
	if slices.ContainsFunc(out, func(v []float32) bool { return len(v) != len(out[0]) }) {
		return nil, "The embedding model's answers don't compare"
	}
	return out, ""
}
