package generation

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library/recipes"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A generate call queues at most 100 jobs and 500 results.
const (
	maxJobs    = 100
	maxResults = 500
)

// Request is what a generate call asks for, by the names its tool gives each argument.
type Request struct {
	Prompt          string              `json:"prompt,omitempty"`
	Prompts         []string            `json:"prompts,omitempty"`
	Kind            string              `json:"kind,omitempty"`
	Models          []string            `json:"models,omitempty"`
	Recipe          string              `json:"recipe,omitempty"`
	RecipeClosest   bool                `json:"recipe_closest,omitempty"`
	RecipeLoRAs     bool                `json:"recipe_loras_only,omitempty"`
	Tier            string              `json:"tier,omitempty"`
	Count           int                 `json:"count,omitempty"`
	Total           int                 `json:"total,omitempty"`
	NegativePrompt  string              `json:"negative_prompt,omitempty"`
	References      []int64             `json:"references,omitempty"`
	Characters      []string            `json:"characters,omitempty"`
	Roles           []string            `json:"roles,omitempty"`
	Muted           []int64             `json:"muted,omitempty"`
	Transcripts     []string            `json:"transcripts,omitempty"`
	Voices          []string            `json:"voices,omitempty"`
	Mask            string              `json:"mask,omitempty"`
	Song            int64               `json:"song,omitempty"`
	LoRAs           []AskedLoRA         `json:"loras,omitempty"`
	Aspect          string              `json:"aspect,omitempty"`
	Resolution      string              `json:"resolution,omitempty"`
	Size            string              `json:"size,omitempty"`
	Seconds         float64             `json:"seconds,omitempty"`
	Seed            *int64              `json:"seed,omitempty"`
	Steps           int                 `json:"steps,omitempty"`
	Guidance        *float64            `json:"guidance,omitempty"`
	Strength        *float64            `json:"strength,omitempty"`
	Sampler         string              `json:"sampler,omitempty"`
	Scheduler       string              `json:"scheduler,omitempty"`
	Settings        provenance.Settings `json:"settings,omitzero"`
	Title           string              `json:"title,omitempty"`
	Notes           string              `json:"notes,omitempty"`
	Titles          []string            `json:"titles,omitempty"`
	SetAside        []string            `json:"set_aside,omitempty"`
	Enhance         string              `json:"enhance,omitempty"`
	EnhanceAddOns   *[]string           `json:"enhance_add_ons,omitempty"`
	Upscale         int                 `json:"upscale,omitempty"`
	UpscaleStrength *float64            `json:"upscale_strength,omitempty"`
	Speed           string              `json:"speed,omitempty"`
	DryRun          bool                `json:"dry_run,omitempty"`
}

// Planned is what a call queues on one model.
type Planned struct {
	Model   string `json:"model"`
	Size    string `json:"size,omitempty"`
	Jobs    int    `json:"jobs"`
	Results int    `json:"results"`
}

// Rejected is a prompt left out of a call whose others queue, by its place from 1.
type Rejected struct {
	Prompt int    `json:"prompt"`
	Title  string `json:"title,omitempty"`
	Reason string `json:"reason"`
}

// Outcome is what a generate call came to: the jobs it queued, a dry run's plan, or neither where it
// only checked a batch's settings.
type Outcome struct {
	Queued *Report
	Plan   []Planned
	// Dropped are the settings a model doesn't take, each saying why.
	Dropped  []string
	Rejected []Rejected
	// Guides are the prompting guides an MCP conversation hasn't had lately, by model.
	Guides map[string]string
}

// call is one generate call as its steps settle it, in the order Generate takes them.
type call struct {
	Service
	a     accounts.Account
	req   Request
	batch batchCall
	speed string

	prompts []string
	// asked are the prompts before their characters' appearances.
	asked      []string
	characters []characters.Character
	pictures   []int64
	rejected   []Rejected
	// refused is Taste's refusal of every prompt, given with any of the LoRAs' strengths.
	refused error

	models   []string
	switched bool
	// draft says the model wasn't named and makes drafts.
	draft   bool
	entries []ModelEntry
	cards   map[string]capability.Set
	count   int
	mask    string
	enhance map[string]string

	jobs    []jobs.Job
	results int
	plan    []Planned
	dropped []string
}

// Generate queues a request's jobs, or, in a dry run or a batch's check (Batch.Checking), says what
// it would. The same request in the same run, told by the raw arguments it came as, answers with
// what the first queued.
func (s Service) Generate(ctx context.Context, a accounts.Account, req Request, raw []byte) (Outcome, error) {
	var err error
	if req.SetAside, err = s.aside(ctx, a, req.SetAside); err != nil {
		return Outcome{}, err
	}
	ctx = settingAside(ctx, req.SetAside)
	c := &call{Service: s, a: a, req: req}
	c.batch, _ = ctx.Value(batchKey{}).(batchCall)
	for _, step := range []func(context.Context) error{c.read, c.screen, c.settled, c.choose, c.prepare, c.build} {
		if err := step(ctx); err != nil {
			return Outcome{}, err
		}
	}
	if c.batch.check > 0 {
		return Outcome{}, c.check(ctx)
	}
	if c.req.DryRun {
		return Outcome{Plan: c.plan, Dropped: c.dropped, Rejected: c.rejected}, nil
	}
	return c.queue(ctx, raw)
}

// read takes the call's prompts, refusing ones that wouldn't run as meant.
func (c *call) read(ctx context.Context) error {
	var ok bool
	if c.speed, ok = jobs.SpeedOf(c.req.Speed); !ok {
		return invalid("choose a speed of automatic, full-speed or side-by-side")
	}
	c.prompts = slices.Clone(c.req.Prompts)
	if c.req.Prompt != "" {
		c.prompts = append([]string{c.req.Prompt}, c.prompts...)
	}
	if len(c.prompts) == 0 || len(c.prompts) > maxJobs {
		return invalid(fmt.Sprintf("give one to %d prompts per call; queue the rest in further calls", maxJobs))
	}
	if c.batch.check > 0 {
		// The prompts come later, each checked as it queues.
		c.prompts = slices.Repeat([]string{"A picture"}, c.batch.check)
	}
	if jobrequest.From(ctx).Kind == "mcp" {
		if problem := promptProblem(c.prompts); problem != "" {
			return invalid(problem)
		}
	}
	return nil
}

const promptLimit = "each prompt must be non-empty text under 16 KiB"

func badPrompt(prompt string) bool { return strings.TrimSpace(prompt) == "" || len(prompt) > 16384 }

// screen checks the prompts one by one, so a call of several queues its valid ones and reports only
// the rejected, instead of throwing them all away when one fails.
func (c *call) screen(ctx context.Context) error {
	if c.batch.check > 0 {
		return nil
	}
	if len(c.prompts) > 1 {
		prompts, titles := make([]string, 0, len(c.prompts)), make([]string, 0, len(c.req.Titles))
		for i, prompt := range c.prompts {
			var title, problem string
			if i < len(c.req.Titles) {
				title = strings.TrimSpace(c.req.Titles[i])
			}
			if badPrompt(prompt) {
				problem = promptLimit
			} else if err := c.wanted(ctx, c.a, true, prompt); err != nil {
				refusal, ok := errors.AsType[Invalid](err)
				if !ok {
					return err
				}
				problem = refusal.Reason
			}
			if problem != "" {
				c.rejected = append(c.rejected, Rejected{Prompt: i + 1, Title: title, Reason: problem})
				continue
			}
			prompts = append(prompts, prompt)
			if len(c.req.Titles) > 0 {
				titles = append(titles, title)
			}
		}
		if len(prompts) > 0 {
			if len(c.rejected) > 0 {
				c.prompts = prompts
				if len(c.req.Titles) > 0 {
					c.req.Titles = titles
				}
			}
			return nil
		}
	}
	// A prompt alone, or every one of several, that Taste refuses is refused with the LoRAs'
	// strengths (build), so one rewrite mends both.
	c.refused = c.wanted(ctx, c.a, true, c.prompts...)
	if _, ok := errors.AsType[Invalid](c.refused); c.refused != nil && !ok {
		return c.refused
	}
	if c.refused == nil && len(c.rejected) > 0 {
		return invalid(c.rejected[0].Reason)
	}
	return nil
}

// settled applies the call's recipe and characters, then checks the arguments that need no model.
func (c *call) settled(ctx context.Context) error {
	if err := c.settle(ctx, c.a, &c.req); err != nil {
		return err
	}
	var err error
	if c.characters, err = c.Cast(ctx, c.a, c.req.Characters); err != nil {
		return err
	}
	c.asked = slices.Clone(c.prompts)
	for i := range c.prompts {
		for _, character := range slices.Backward(c.characters) {
			c.prompts[i] = character.Prompt(c.prompts[i])
		}
	}
	c.pictures = characters.CharacterReferences(c.characters)
	if !slices.Contains(provenance.Kinds, c.req.Kind) || c.req.Count < 0 || c.req.Count > maxResults || len(c.req.Models) > 10 {
		return invalid(fmt.Sprintf("choose image, video or audio, up to ten models and a count up to %d", maxResults))
	}
	if len(c.req.Notes) > 2000 {
		return invalid("keep notes within 2,000 characters")
	}
	if len(c.req.Title) > items.MaxTitle || slices.ContainsFunc(c.req.Titles, func(title string) bool { return len(title) > items.MaxTitle }) {
		return invalid(fmt.Sprintf("keep each title to %d bytes", items.MaxTitle))
	}
	if len(c.req.Models) == 0 && c.req.Tier != "" && capability.SpeedOf(c.req.Tier) == "" {
		return invalid("choose a tier of " + strings.Join(capability.Speeds, " or "))
	}
	return nil
}

// choose settles the models the call runs on and reads their cards.
func (c *call) choose(ctx context.Context) error {
	var err error
	if len(c.req.Models) == 0 && c.req.Kind == "image" {
		if c.draft, err = c.drafts(ctx, c.a, c.req, c.pictured()); err != nil {
			return err
		}
	}
	c.models = c.req.Models
	if c.batch.Batch != nil && c.batch.models != nil {
		c.models, c.switched = slices.Clone(c.batch.models), c.batch.switched
	} else if len(c.models) == 0 {
		model, moved, err := c.unnamedModel(ctx, c.a, c.req, c.pictured())
		if err != nil {
			return err
		}
		c.models, c.switched = []string{model}, moved
	}
	c.cards = map[string]capability.Set{}
	local := slices.ContainsFunc(c.models, func(m string) bool { return c.Queue.ProviderOf(c.req.Kind, m) != provenance.ProviderCloud })
	if c.req.Aspect != "" || c.req.Resolution != "" || c.req.Kind == "image" || local {
		if c.entries, err = c.catalogue(ctx, c.a, c.req.Kind); err != nil {
			return err
		}
		for _, entry := range c.entries {
			c.cards[entry.ID] = entry.Capabilities
		}
		for i, model := range c.models {
			c.models[i] = modelID(c.entries, model)
		}
		if err := c.served(ctx, c.a, c.entries, c.req.Kind, c.models); err != nil {
			return err
		}
	}
	if c.Cloud != nil && c.Cloud.Generation != nil {
		for _, model := range c.models {
			if _, ok := c.cards[model]; !ok {
				if card, ok := c.Cloud.Generation(model); ok {
					c.cards[model] = card
				}
			}
		}
	}
	return nil
}

// pictured reports whether the call's model is to take pictures of someone: its characters', or the one its
// batch makes first.
func (c *call) pictured() bool {
	return len(c.pictures) > 0 || c.batch.Batch != nil && c.batch.Pictured
}

// prepare settles how many each prompt makes, the mask and what adapts the prompts.
func (c *call) prepare(ctx context.Context) error {
	var err error
	c.count = max(1, c.req.Count)
	if c.req.Count == 0 && c.req.Kind == "image" {
		if c.count, err = c.Store.Settings.ImageCount(ctx, c.a.ID); err != nil {
			return err
		}
	}
	if c.req.Mask != "" {
		if err := checkMask(c.req); err != nil {
			return err
		}
		if c.batch.Batch != nil && c.batch.mask != "" {
			c.mask = c.batch.mask
		} else if !c.req.DryRun && c.refused == nil && c.batch.check == 0 {
			if c.mask, err = c.paintMask(ctx, c.a, c.req); err != nil {
				return err
			}
			if c.batch.Batch != nil {
				c.batch.mask = c.mask
			}
		}
	}
	if c.batch.check == 0 && c.refused == nil {
		c.enhance, err = c.adapting(ctx, c.a, c.req, c.entries, c.models)
	}
	return err
}

// build makes the jobs of every model, each within its card, its LoRAs and Taste, and refuses more
// than one call may queue.
func (c *call) build(ctx context.Context) error {
	// A call is one run, named by its title: calls with the same title join across a conversation, and
	// untitled ones join the turn's run. A prompt's own title names only its results.
	scope, run := jobrequest.From(ctx).Ref, jobrequest.Run(ctx)
	if run == "" {
		scope = "call:" + rand.Text()
		run = scope
	}
	title := strings.TrimSpace(c.req.Title)
	if title != "" {
		run = scope + "/" + strings.ToLower(title)
	}
	title = cmp.Or(title, jobrequest.RunTitle(ctx))
	for _, model := range c.models {
		settings, err := c.settingsFor(ctx, model)
		if err != nil {
			return err
		}
		jobs, results := len(c.jobs), c.results
		if err := c.modelJobs(ctx, model, settings, run, title); err != nil {
			return err
		}
		c.plan = append(c.plan, Planned{Model: model, Size: settings.Size, Jobs: len(c.jobs) - jobs, Results: c.results - results})
	}
	if c.refused != nil {
		return c.refused
	}
	jobs, results := len(c.jobs), c.results
	if c.batch.Batch != nil {
		jobs, results = jobs+len(c.batch.jobs), results+c.batch.results
	}
	if jobs > maxJobs || results > maxResults {
		return invalid(fmt.Sprintf("that is %d jobs and %d results; one call makes at most %d jobs and %d results, so queue the rest in further calls", jobs, results, maxJobs, maxResults))
	}
	return nil
}

// settingsFor are the settings the call runs a model with, refused where Taste or its LoRAs don't
// allow them.
func (c *call) settingsFor(ctx context.Context, model string) (provenance.Settings, error) {
	card := c.cards[model]
	req, local := c.req, c.Queue.ProviderOf(c.req.Kind, model) != provenance.ProviderCloud
	if local {
		called, err := c.calledLoRAs(ctx, c.a, model, req.LoRAs)
		if err != nil {
			return provenance.Settings{}, err
		}
		req.LoRAs = called
	}
	settings, dropped, err := c.requestSettings(ctx, req, model, card)
	if strength, ok := errors.AsType[Invalid](err); ok && c.refused != nil && strength.Rule == ruleStrength {
		return settings, Invalid{Rule: ruleTaste + ", " + ruleStrength, Reason: c.refused.Error() + "; " + strength.Reason}
	}
	if err != nil {
		return settings, err
	}
	settings.References = withPictures(c.req.Kind, settings.References, c.pictures, card)
	if c.draft {
		settings.Size = draftSize(c.req, settings, card)
	}
	if err := c.WantedSettings(ctx, c.a, model, settings, card); err != nil {
		return settings, err
	}
	c.dropped = append(c.dropped, dropped...)
	if local {
		err = c.fitLoRAs(ctx, model, settings.LoRAs)
	}
	return settings, err
}

// modelJobs adds the jobs that run every prompt on a model.
func (c *call) modelJobs(ctx context.Context, model string, made provenance.Settings, run, title string) error {
	kind, provider := c.req.Kind, c.Queue.ProviderOf(c.req.Kind, model)
	// A local image job makes up to settings.MaxImageCount results; a cloud or video job makes one.
	perJob := 1
	if kind == "image" && provider != provenance.ProviderCloud {
		perJob = settings.MaxImageCount
	}
	names := make([]string, len(c.characters))
	for i, character := range c.characters {
		names[i] = character.Name
	}
	for i, prompt := range c.prompts {
		if badPrompt(prompt) {
			return invalid(promptLimit)
		}
		in := jobs.JobInput{Settings: made, Prompt: prompt, Enhance: cmp.Or(c.req.Enhance, c.enhance[model]), EnhanceAddOns: c.req.EnhanceAddOns, Mask: c.mask, Speed: c.speed}
		switch c.req.Upscale {
		case 0:
		case 2, 4:
			in.UpscaleAfter, in.UpscaleSize = true, strconv.Itoa(c.req.Upscale)+"x"
		default:
			return invalid("choose an upscale of 2 or 4")
		}
		in.UpscaleStrength = c.req.UpscaleStrength
		for left := c.count; left > 0; left -= perJob {
			n := min(left, perJob)
			in.Count = nil
			// Radiance makes its own default count unless told, so an image job always says.
			if kind == "image" && (n > 1 || provider != provenance.ProviderCloud) {
				batch := int64(n)
				in.Count = &batch
			}
			job := in.Job(kind, provider)
			job.Model, job.SetAside = model, c.req.SetAside
			if c.req.Characters != nil {
				job.Characters = characters.CharacterIDs(c.characters)
			}
			if len(names) > 0 {
				job.History = prompthistory.Beginning(ctx, c.asked[i], made.Negative).
					With(provenance.PromptStep{Step: provenance.StepCharacters, Detail: strings.Join(names, ", "), Prompt: prompt, Negative: made.Negative})
				job.History = besidePictures(job.History, kind, made.References, c.pictures)
			}
			if i < len(c.req.Titles) {
				job.ResultTitle = strings.TrimSpace(c.req.Titles[i])
			}
			job.Run, job.SetTitle, job.SetNotes = run, title, c.req.Notes
			if c.switched {
				job = c.Queue.Switched(job, "", "")
			}
			c.jobs = append(c.jobs, job)
			c.results += n
		}
	}
	return nil
}

// check has the queue check a batch's settings on each model, which its prompts then keep.
func (c *call) check(ctx context.Context) error {
	images := 0
	if c.req.Kind == "image" {
		images = max(jobrequest.Total(ctx, c.results), c.req.Total)
	}
	for _, model := range c.models {
		at := slices.IndexFunc(c.jobs, func(j jobs.Job) bool { return j.Model == model })
		if err := c.Queue.CheckBatch(ctx, c.a, c.jobs[at], images); err != nil {
			return c.unlisted(err)
		}
	}
	// The first prompts draft with the rest.
	jobrequest.WithTotal(ctx, images)
	c.batch.models, c.batch.switched = c.models, c.switched
	return nil
}

// unlisted is an admission error, one for an unknown model naming the listed ones it resembles.
func (c *call) unlisted(err error) error {
	if errors.Is(err, failures.ErrUnknownModel) {
		return unknownModels(err, c.entries, c.req.Kind, c.models)
	}
	return err
}

// queue admits the call's jobs and reports them, unless the same call just did.
func (c *call) queue(ctx context.Context, raw []byte) (Outcome, error) {
	key := fmt.Sprintf("%p/%d/%s/%s", c.Store, c.a.ID, jobrequest.Run(ctx), raw)
	if c.batch.Batch != nil {
		key += "/" + strconv.Itoa(c.batch.copy)
	}
	if earlier, ok := recentGenerates.get(key); ok {
		if c.batch.Batch == nil {
			return earlier.outcome, nil
		}
		c.batch.jobs = append(c.batch.jobs, earlier.jobs...)
		report, err := c.report(ctx, c.a, c.batch.jobs)
		return Outcome{Queued: report}, err
	}
	if c.req.Total > 0 {
		ctx = jobrequest.WithTotal(ctx, c.req.Total)
	}
	admit := c.Queue.AdmitBatch
	if c.batch.Batch != nil {
		admit = c.Queue.AdmitRecorded
	}
	if err := admit(ctx, c.a, c.jobs, c.batch.record()); err != nil {
		return Outcome{}, c.unlisted(err)
	}
	shown := c.jobs
	if c.batch.Batch != nil {
		// The jobs are saved, so they count even if what follows fails.
		c.batch.jobs, c.batch.results = append(c.batch.jobs, c.jobs...), c.batch.results+c.results
		shown = c.batch.jobs
	}
	report, err := c.report(ctx, c.a, shown)
	if err != nil {
		return Outcome{}, err
	}
	out := Outcome{Queued: report, Dropped: c.dropped, Rejected: c.rejected}
	if jobrequest.From(ctx).Kind == "mcp" {
		if out.Guides, err = c.newGuides(ctx, c.a, c.entries, c.req.Kind, c.models); err != nil {
			return Outcome{}, err
		}
	}
	recentGenerates.put(key, recentCall{outcome: out, jobs: c.jobs})
	return out, nil
}

// ModelOf is the ID of the model a request runs on, the first where it names several, for what a
// caller readies before it.
func (s Service) ModelOf(ctx context.Context, a accounts.Account, req Request) (string, error) {
	if err := s.settle(ctx, a, &req); err != nil {
		return "", err
	}
	if len(req.Models) > 0 {
		return s.Model(ctx, a, req.Kind, req.Models[0])
	}
	cast, err := s.Cast(ctx, a, req.Characters)
	if err != nil {
		return "", err
	}
	model, _, err := s.unnamedModel(ctx, a, req, len(characters.CharacterReferences(cast)) > 0)
	return model, err
}

// settle applies a generate call's recipe, its model, kind and settings under those the call names,
// and the kind of a call that names none.
func (s Service) settle(ctx context.Context, a accounts.Account, args *Request) error {
	if args.Recipe != "" {
		recipe, err := recipes.Named(ctx, s.Services, a, args.Recipe, args.RecipeClosest, args.RecipeLoRAs)
		if err != nil {
			return err
		}
		if recipe.Model != "" {
			if len(args.Models) > 0 || args.Tier != "" {
				return invalid("a recipe names its own model; leave out models and tier")
			}
			if args.Kind != "" && args.Kind != recipe.Kind {
				return invalid("the recipe " + recipe.Name + " makes " + recipe.Kind + ", not " + args.Kind)
			}
			args.Kind, args.Models = recipe.Kind, []string{recipe.Model}
		}
		if args.Settings, err = overRecipe(recipe.Settings, args.Settings, args.Aspect+args.Resolution+args.Size != ""); err != nil {
			return err
		}
	}
	if len(args.Voices) > 0 {
		args.Kind = cmp.Or(args.Kind, "audio")
	}
	args.Kind = cmp.Or(args.Kind, "image")
	if err := s.speak(ctx, a, args); err != nil {
		return err
	}
	// A class named as the model, as preferences may show one, is its tier.
	if len(args.Models) == 1 && settings.IsSpeed(args.Models[0]) {
		args.Models, args.Tier = nil, args.Models[0]
	}
	return nil
}

// Cast are the saved characters a call names.
func (s Service) Cast(ctx context.Context, a accounts.Account, names []string) ([]characters.Character, error) {
	if len(names) > capability.MaxReferences {
		return nil, invalid(fmt.Sprintf("name at most %d characters", capability.MaxReferences))
	}
	out := make([]characters.Character, len(names))
	for i, name := range names {
		var err error
		if out[i], err = s.Character(ctx, a, name); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Character is the account's character of a name.
func (s Service) Character(ctx context.Context, a accounts.Account, name string) (characters.Character, error) {
	c, err := s.Store.Characters.CharacterNamed(ctx, a.ID, name)
	if errors.Is(err, sql.ErrNoRows) {
		err = invalid("no character is named " + name + "; characters lists them")
	}
	return c, err
}

// starts reports whether a video call starts from one of its references, as one with no role does.
func (r Request) starts() bool {
	for i := range r.References {
		if i >= len(r.Roles) || r.Roles[i] == "" || r.Roles[i] == "start" {
			return true
		}
	}
	return false
}

// unnamedModel is the model of a settled generate call that names none, pictured where its
// characters have pictures, and whether it switched from a default Radiance no longer serves.
func (s Service) unnamedModel(ctx context.Context, a accounts.Account, args Request, pictured bool) (string, bool, error) {
	kind := args.Kind
	if kind == "image" && (len(args.References) > 0 || pictured) {
		kind = "edit"
	}
	if kind == "video" && args.starts() {
		kind = string(RoleAnimate)
	}
	model, moved, err := s.Unnamed(ctx, a, kind, args.Tier)
	// Without a model that takes their pictures, characters keep to their appearance in words.
	if err != nil && kind == "edit" && len(args.References) == 0 {
		kind = "image"
		model, moved, err = s.Unnamed(ctx, a, kind, args.Tier)
	}
	var names []string
	for _, l := range args.LoRAs {
		names = append(names, l.Name)
	}
	if len(names) == 0 {
		for _, l := range args.Settings.LoRAs {
			names = append(names, l.Name)
		}
	}
	if err == nil && len(names) > 0 {
		model, err = s.loraModel(ctx, a, kind, args.Tier, model, names)
	}
	return model, moved, err
}

// drafts reports whether an image call that names no model makes drafts: it asks for Fast, or for no
// tier while the account's default (an edit's its Edit Model) is Fast or unset. A model chosen by name,
// in the call or as the default, runs at its stock size.
func (s Service) drafts(ctx context.Context, a accounts.Account, args Request, pictured bool) (bool, error) {
	if args.Tier != "" {
		return capability.SpeedOf(args.Tier) == settings.SpeedFast, nil
	}
	kind := "image"
	if len(args.References) > 0 || pictured {
		kind = "edit"
	}
	defaults, err := s.defaults(ctx, a)
	return cmp.Or(defaults.of(kind), settings.SpeedFast) == settings.SpeedFast, err
}
