package tools

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/people"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A generate call queues at most 100 jobs and 500 results.
const (
	maxToolJobs    = 100
	maxToolResults = 500
	maxToolPeople  = 2
)

type loraArgument struct {
	Name     string   `json:"name"`
	Strength *float64 `json:"strength,omitempty"`
}

type generateArgs struct {
	Prompt         string         `json:"prompt,omitempty"`
	Prompts        []string       `json:"prompts,omitempty"`
	Kind           string         `json:"kind,omitempty"`
	Models         []string       `json:"models,omitempty"`
	Tier           string         `json:"tier,omitempty"`
	Count          int            `json:"count,omitempty"`
	NegativePrompt string         `json:"negative_prompt,omitempty"`
	References     []int64        `json:"references,omitempty"`
	People         []string       `json:"people,omitempty"`
	LoRAs          []loraArgument `json:"loras,omitempty"`
	Aspect         string         `json:"aspect,omitempty"`
	Resolution     string         `json:"resolution,omitempty"`
	Detail         string         `json:"detail,omitempty"`
	Size           string         `json:"size,omitempty"`
	Seconds        float64        `json:"seconds,omitempty"`
	Seed           *int64         `json:"seed,omitempty"`
	Steps          int            `json:"steps,omitempty"`
	Guidance       *float64       `json:"guidance,omitempty"`
	Sampler        string         `json:"sampler,omitempty"`
	Scheduler      string         `json:"scheduler,omitempty"`
	Settings       store.Settings `json:"settings,omitzero"`
	Title          string         `json:"title,omitempty"`
	Enhance        string         `json:"enhance,omitempty"`
}

// enhanceSchema is the enhance argument of the tools that queue prompts.
const enhanceSchema = `"enhance":{"type":"string","description":"How Studio rewrites each prompt with the model's prompting guide before it runs: off sends it as written, improve:tidy fixes wording and adds nothing, improve:enhance expands what it already says, improve:creative adds details freely, or another Improve Prompt style id from library. Omit to run it as written."}`

const generateSchema = enhanceSchema + `,"prompt":{"type":"string","description":"A finished prompt."},
"prompts":{"type":"array","items":{"type":"string"},"maxItems":100,"description":"Several finished prompts, queued together as one run. Each is new, unlike the others and any earlier prompt, unless the user asks for the same again."},
"kind":{"enum":["image","video"],"description":"What to make; defaults to image."},
"models":{"type":"array","items":{"type":"string"},"maxItems":10,"description":"An array of model IDs from models, even for one model, such as [\"id\"]; there is no singular model argument. Each runs every prompt. Omit for the account's default model, which models marks in defaultFor, or to pick by tier; name a model only when the user asks for it."},
"tier":{"enum":["turbo","fast","standard","quality"],"description":"Pick a model by speed when no model is named."},
"count":{"type":"integer","minimum":1,"maximum":500,"description":"Results per prompt and model; one call makes at most 500. Always pass the number the user asks for, such as 1 for one image; omit it only when they give none, for the account's default count."},
"title":{"type":"string","description":"A short Title Case name for the run, such as its subject; keep names the user gave."},
"negative_prompt":{"type":"string","description":"What to keep out of the result."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery image IDs to edit from or follow."},
"people":{"type":"array","items":{"type":"string"},"maxItems":2,"description":"Saved people, as people lists them, to include as if mentioned with @Name."},
"loras":{"type":"array","maxItems":8,"description":"LoRAs from loras, only when the user asks.","items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string","description":"The LoRA's name as loras lists it."},"strength":{"type":"number","minimum":-2,"maximum":2,"description":"Non-zero strength; omit for the LoRA's default."}},"required":["name"]}},
"aspect":{"type":"string","description":"Width to height, such as 16:9."},
"resolution":{"enum":["480p","720p","1080p"],"description":"A video's scale."},
"detail":{"enum":["standard","high"],"description":"An image's canvas: standard, the default, makes about one megapixel in the model's default shape; high makes the model's full default size. Use high only when the user asks for quality, high resolution or detail."},
"size":{"type":"string","description":"Exact WIDTHxHEIGHT; overrides aspect and resolution. An image stays within its model's maxPixels and sizeMultiple from models."},
"seconds":{"type":"number","minimum":0,"description":"Video length in seconds, within the clip lengths models lists for the model."},
"seed":{"type":"integer","minimum":-1,"description":"Fixed seed, or -1 for random."},
"steps":{"type":"integer","minimum":1,"description":"Sampling steps; leave at the model's default unless asked. A model with fixedSteps in models takes only that many."},
"guidance":{"type":"number","description":"Guidance scale; leave at the model's default unless asked."},
"sampler":{"type":"string","description":"A sampler the model lists."},
"scheduler":{"type":"string","description":"A scheduler the model lists."},
"settings":{"type":"object","description":"Other settings by Studio's names, such as quality or background; the named arguments above replace their own."}`

func (s services) generationTools() map[string]plugin.Tool {
	ids := `"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":16,"description":"Gallery item IDs."}`
	return map[string]plugin.Tool{
		"generate": {Title: "Generate", Generates: true, Mutates: true, InputSchema: plugin.Schema(generateSchema, ""), Call: s.generate,
			Description: "Queue images or videos from finished prompts on one or more models, with references, saved people, LoRAs and a speed tier. Returns the queued jobs; results arrive in the background."},
		"reuse": {Title: "Reuse Result", Generates: true, Mutates: true, Call: s.reuse, InputSchema: plugin.Schema(ids+`,
"mode":{"enum":["again","same_seed","reference"],"description":"again: new seed; same_seed: keep the seed; reference: use the item as a reference image."},
"prompt":{"type":"string","description":"A revised finished prompt."},
"model":{"type":"string","description":"Recreate on another model."},
"kind":{"enum":["image","video"],"description":"What the other model makes."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(store.MaxImageCount)+`,"description":"Results per item."},
"settings":{"type":"object","description":"Settings to change, by Studio's names: steps, guidance, negative, seed, size, seconds, count, sampler, scheduler, quality, background, loras as [{name, strength}]."},`+enhanceSchema, `"ids"`),
			Description: "Run gallery items again: with a new seed, the same seed, a revised prompt, on another model, or as a reference image."},
		"upscale": {Title: "Upscale", Generates: true, Mutates: true, Call: s.upscale, InputSchema: plugin.Schema(`"id":{"type":"integer","description":"Gallery image or video ID."},
"scale":{"enum":[2,4],"description":"How many times larger; omit for 2. The upscaler's card limits what it reaches."}`, `"id"`),
			Description: "Queue an upscale of a gallery image or video with the account's default upscaler. Returns the queued job; the larger result arrives in the background."},
		"models": {Title: "Models", Call: s.models, InputSchema: plugin.Schema(`"kind":{"enum":["image","video","chat"],"description":"Only models of this kind."}`, ""),
			Description: "List the Radiance models this account may use, with what each accepts, its speed tier, the kinds it is the account's default for and the prompting guides to follow when writing its prompts."},
	}
}

func (s services) generate(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args generateArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	prompts := args.Prompts
	if args.Prompt != "" {
		prompts = append([]string{args.Prompt}, prompts...)
	}
	if len(prompts) == 0 || len(prompts) > maxToolJobs {
		return nil, invalid(fmt.Sprintf("give one to %d prompts per call; queue the rest in further calls", maxToolJobs))
	}
	if args.Kind == "" {
		args.Kind = "image"
	}
	if args.Kind != "image" && args.Kind != "video" || args.Count < 0 || args.Count > maxToolResults || len(args.Models) > 10 {
		return nil, invalid(fmt.Sprintf("choose image or video, up to ten models and a count up to %d", maxToolResults))
	}
	if len(args.Title) > store.MaxTitle {
		return nil, invalid(fmt.Sprintf("keep the title to %d bytes", store.MaxTitle))
	}
	if args.Tier != "" && len(args.Models) > 0 || args.Tier != "" && !slices.Contains(queue.Tiers, args.Tier) {
		return nil, invalid("give models or a tier, not both")
	}
	people, err := s.people(ctx, a, args.People)
	if err != nil {
		return nil, err
	}
	models := args.Models
	if len(models) == 0 {
		kind := args.Kind
		if kind == "image" && len(args.References) > 0 {
			kind = "edit"
		}
		model, err := s.pickModel(ctx, a, kind, args.Tier)
		if err != nil {
			return nil, err
		}
		models = []string{model}
	}
	if !slices.Contains([]string{"", "standard", "high"}, args.Detail) {
		return nil, invalid("choose standard or high detail")
	}
	cards := map[string]queue.Capabilities{}
	if args.Aspect != "" || args.Resolution != "" || args.Kind == "image" {
		entries, err := s.catalogue(ctx, a, args.Kind)
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			cards[entry.ID] = entry.Capabilities
		}
	}
	count := max(1, args.Count)
	if args.Count == 0 && args.Kind == "image" {
		if count, err = s.Store.ImageCount(ctx, a.ID); err != nil {
			return nil, err
		}
	}
	jobs := []store.Job{}
	results := 0
	for _, model := range models {
		settings, err := s.requestSettings(ctx, args, model, cards[model])
		if err != nil {
			return nil, err
		}
		kind, provider := args.Kind, queue.ReusedProvider(args.Kind, model)
		if provider != store.ProviderCloud {
			if err := s.fitLoRAs(ctx, model, settings.LoRAs); err != nil {
				return nil, err
			}
		}
		// An image job makes up to store.MaxImageCount results; a video job makes one.
		perJob := 1
		if kind == "image" {
			perJob = store.MaxImageCount
		}
		for _, prompt := range prompts {
			if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 {
				return nil, invalid("each prompt must be non-empty text under 16 KiB")
			}
			for _, name := range people {
				if !strings.Contains(strings.ToLower(prompt), "@"+strings.ToLower(name)) {
					prompt = "@" + name + " " + prompt
				}
			}
			in := store.JobInput{Settings: settings, Prompt: prompt, Enhance: args.Enhance}
			for left := count; left > 0; left -= perJob {
				n := min(left, perJob)
				in.Count = nil
				// Radiance makes its own default count unless told, so an image job always says.
				if kind == "image" && (n > 1 || provider != store.ProviderCloud) {
					batch := int64(n)
					in.Count = &batch
				}
				job := in.Job(kind, provider)
				job.Model = model
				jobs = append(jobs, job)
				results += n
			}
		}
	}
	if len(jobs) > maxToolJobs || results > maxToolResults {
		return nil, invalid(fmt.Sprintf("that is %d jobs and %d results; one call makes at most %d jobs and %d results, so queue the rest in further calls", len(jobs), results, maxToolJobs, maxToolResults))
	}
	key := fmt.Sprintf("%p/%d/%s", s.Store, a.ID, raw)
	if earlier, ok := recentGenerates.get(key); ok {
		return earlier, nil
	}
	if err := s.Queue.AdmitBatch(ctx, a, jobs, nil); err != nil {
		return nil, err
	}
	if args.Title != "" {
		set, err := s.Store.JobSet(ctx, a.ID, jobs[0].ID)
		if err == nil {
			err = s.Store.TitleSet(ctx, a.ID, set, args.Title)
		}
		if err != nil {
			return nil, err
		}
	}
	out, err := s.queued(ctx, a, jobs)
	if err == nil {
		recentGenerates.put(key, out)
	}
	return out, err
}

// recentGenerates answers a generate call repeated within two minutes, as a client retrying a
// call it thinks failed does, with the jobs the first one queued.
var recentGenerates = recentCalls{calls: map[string]recentCall{}}

type recentCall struct {
	at     time.Time
	result map[string]any
}

type recentCalls struct {
	mu    sync.Mutex
	calls map[string]recentCall
}

func (r *recentCalls) get(key string) (map[string]any, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, call := range r.calls {
		if time.Since(call.at) > 2*time.Minute {
			delete(r.calls, k)
		}
	}
	call, ok := r.calls[key]
	return call.result, ok
}

func (r *recentCalls) put(key string, result map[string]any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls[key] = recentCall{time.Now(), result}
}

// people checks the saved people a generate call names and returns their saved names.
func (s services) people(ctx context.Context, a store.Account, names []string) ([]string, error) {
	if len(names) == 0 {
		return nil, nil
	}
	if len(names) > maxToolPeople {
		return nil, plugin.ToolError{Message: fmt.Sprintf("Name at most %d saved people", maxToolPeople)}
	}
	if !a.Access.Features["people"] || !s.Enabled("people") {
		return nil, plugin.ToolError{Message: "Saved people aren't available to this account: " + strings.Join(names, ", ")}
	}
	saved, err := people.Names(ctx, s.Store, a)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, name := range names {
		index := slices.IndexFunc(saved, func(saved string) bool { return strings.EqualFold(saved, strings.TrimSpace(name)) })
		if index < 0 {
			return nil, plugin.ToolError{Message: fmt.Sprintf("No saved person is named %s", name)}
		}
		out = append(out, saved[index])
	}
	return out, nil
}

// fitLoRAs refuses, before anything queues, LoRAs the model doesn't have or that Radiance says
// don't apply to it, naming them so the assistant can choose again from the loras tool.
func (s services) fitLoRAs(ctx context.Context, model string, loras []store.LoRA) error {
	if len(loras) == 0 {
		return nil
	}
	// A model Radiance can't list LoRAs for now is left to Radiance to judge once queued.
	raw, err := s.Radiance.LoRAs(ctx, model)
	var list struct{ Data []struct{ ID string } }
	if err != nil || json.Unmarshal(raw, &list) != nil {
		return nil
	}
	var missing, misfits []string
	for _, lora := range loras {
		switch {
		case !slices.ContainsFunc(list.Data, func(a struct{ ID string }) bool { return a.ID == lora.Name }):
			missing = append(missing, lora.Name)
		default:
			if fits, known := s.Radiance.LoRAFits(ctx, model, lora.Name); known && !fits {
				misfits = append(misfits, lora.Name)
			}
		}
	}
	var problems []string
	if len(missing) > 0 {
		problems = append(problems, model+" has no LoRA named "+strings.Join(missing, ", "))
	}
	if len(misfits) > 0 {
		problems = append(problems, strings.Join(misfits, ", ")+" doesn't fit "+model)
	}
	if len(problems) > 0 {
		return invalid(strings.Join(problems, "; ") + "; choose from the loras tool's list for this model, or leave LoRAs out")
	}
	return nil
}

// requestSettings turns the tool's named controls, over its other settings, into one model's.
func (s services) requestSettings(ctx context.Context, args generateArgs, model string, card queue.Capabilities) (store.Settings, error) {
	settings := args.Settings
	if args.NegativePrompt != "" {
		settings.Negative = args.NegativePrompt
	}
	if len(args.References) > 0 {
		settings.References = nil
	}
	for _, id := range args.References {
		settings.References = append(settings.References, store.Reference{ID: id})
	}
	if len(args.LoRAs) > 0 {
		settings.LoRAs = nil
	}
	for _, lora := range args.LoRAs {
		if strings.TrimSpace(lora.Name) == "" || strings.Contains(lora.Name, ":") {
			return settings, invalid("name each LoRA as the loras tool lists it")
		}
		// Radiance applies a LoRA at full strength unless told otherwise.
		strength := 1.0
		if lora.Strength != nil {
			strength = *lora.Strength
		}
		if strength == 0 || strength < -2 || strength > 2 {
			return settings, invalid("give each LoRA a non-zero strength from -2 to 2, or leave it out")
		}
		settings.LoRAs = append(settings.LoRAs, store.LoRA{Name: lora.Name, Strength: strength})
	}
	if args.Seconds < 0 {
		return settings, invalid("choose a positive video length")
	}
	if args.Seconds > 0 {
		settings.Seconds = &args.Seconds
	}
	if args.Seed != nil {
		settings.Seed = nil
		if *args.Seed >= 0 {
			seed := uint64(*args.Seed)
			settings.Seed = &seed
		}
	}
	if args.Steps > 0 {
		steps := int64(args.Steps)
		settings.Steps = &steps
	}
	if args.Guidance != nil {
		settings.Guidance = args.Guidance
	}
	if args.Sampler != "" {
		settings.Sampler = args.Sampler
	}
	if args.Scheduler != "" {
		settings.Scheduler = args.Scheduler
	}
	switch {
	case args.Size != "":
		if w, h := radiance.Size(args.Size); w <= 0 || h <= 0 {
			return settings, invalid("give size as WIDTHxHEIGHT")
		}
		settings.Size = args.Size
	case args.Aspect != "" || args.Resolution != "" ||
		// An image takes its model's full default size only when asked for detail; a cloud
		// model keeps its own.
		args.Kind == "image" && settings.Size == "" && args.Detail != "high" && queue.ReusedProvider(args.Kind, model) != store.ProviderCloud:
		defaults, err := library.ModelDefaults(ctx, s.Store)
		if err != nil {
			return settings, err
		}
		size, err := sizeFor(args, defaults[model].Size, card)
		if err != nil {
			return settings, err
		}
		settings.Size = size
	}
	return settings, nil
}

// sizeFor is the requested aspect, else the shape of the model's default size, at a video's named
// resolution, or an image's standard or, for high detail, the default size's canvas, within its
// card.
func sizeFor(args generateArgs, defaultSize string, card queue.Capabilities) (string, error) {
	width, height := radiance.Size(defaultSize)
	shaped := width > 0 && height > 0
	ratio := 1.0
	switch {
	case args.Aspect != "":
		w, h, ok := strings.Cut(args.Aspect, ":")
		x, errX := strconv.ParseFloat(w, 64)
		y, errY := strconv.ParseFloat(h, 64)
		if !ok || errX != nil || errY != nil || x <= 0 || y <= 0 || x/y > 4 || y/x > 4 {
			return "", invalid("give the aspect as width:height, such as 16:9")
		}
		ratio = x / y
	case args.Kind == "video":
		ratio = 16.0 / 9
	case shaped:
		ratio = float64(width) / float64(height)
	}
	area := queue.StandardPixels
	switch args.Resolution {
	case "480p", "720p", "1080p":
		short, _ := strconv.Atoi(strings.TrimSuffix(args.Resolution, "p"))
		area = int(float64(short*short) * max(ratio, 1/ratio))
	case "":
		if args.Detail == "high" && shaped {
			area = width * height
		}
	default:
		return "", invalid("choose a video resolution of 480p, 720p or 1080p")
	}
	return card.Fit(ratio, area), nil
}

type modelEntry struct {
	ID           string             `json:"id"`
	Tier         string             `json:"tier,omitempty"`
	Capabilities queue.Capabilities `json:"capabilities"`
	Edits        bool               `json:"editsImages,omitempty"`
	Chat         bool               `json:"chat,omitempty"`
	// Guides are Library's prompting guides for the model, which models adds, written out on the
	// first model that follows them and named by that model's ID on the rest.
	Guides []string `json:"guides,omitempty"`
	// DefaultFor lists the kinds (image, edit, video, chat) the model is the account's default for.
	DefaultFor []string `json:"defaultFor,omitempty"`
	// kin is the model and the rest of its family, whose guides it follows without its own.
	kin []string
	// state is the model's place in Radiance's router, such as resident or failed.
	state string
}

func (s services) catalogue(ctx context.Context, a store.Account, kind string) ([]modelEntry, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return nil, err
	}
	defaults, err := library.ModelDefaults(ctx, s.Store)
	if err != nil {
		return nil, err
	}
	cards, err := library.Capabilities(ctx, s.Store, models)
	if err != nil {
		return nil, err
	}
	chosen, err := s.defaults(ctx, a)
	if err != nil {
		return nil, err
	}
	out := []modelEntry{}
	for _, m := range models {
		if m.Member {
			continue
		}
		entry := modelEntry{ID: m.ID, Capabilities: cards[m.ID], Edits: m.Capabilities.ImageEdit, Chat: m.Capabilities.Chat, kin: radiance.Kin(models, m.ID), state: m.State}
		for _, k := range []string{"image", "edit", "video", "chat"} {
			if chosen[k] == m.ID {
				entry.DefaultFor = append(entry.DefaultFor, k)
			}
		}
		if entry.Capabilities.Kind != "" {
			entry.Tier = entry.Capabilities.Tier(defaults[m.ID].Steps)
		}
		if kind == "" || entry.Capabilities.Kind == kind || kind == "chat" && entry.Chat {
			out = append(out, entry)
		}
	}
	return out, nil
}

// defaults is the account's default model of each kind from Settings › Defaults: image, edit
// (falling back to the image default), video and chat.
func (s services) defaults(ctx context.Context, a store.Account) (map[string]string, error) {
	work, _, err := s.Store.Work(ctx)
	if err != nil {
		return nil, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	work = work.For(prefs)
	return map[string]string{"image": work.ImageModel, "edit": cmp.Or(work.EditModel, work.ImageModel), "video": work.VideoModel, "chat": work.TextModel}, nil
}

// pickModel chooses the account's model of a kind: image, edit (an image model that takes
// references), video or chat. Without a tier it takes the kind's default from Settings › Defaults, an
// edit falling back to the image default. Otherwise it takes the tier, or the fastest sensible one:
// fast, turbo, standard, then quality. An empty standard tier falls back to quality and turbo to fast.
// Without a chat default, a chat model is assistant.model, else a resident one, else the first.
func (s services) pickModel(ctx context.Context, a store.Account, kind, tier string) (string, error) {
	if tier == "" {
		defaults, err := s.defaults(ctx, a)
		if err != nil {
			return "", err
		}
		if model := defaults[kind]; model != "" {
			return model, nil
		}
	}
	edit := kind == "edit"
	if edit {
		kind = "image"
	}
	models, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", err
	}
	if edit {
		models = slices.DeleteFunc(models, func(m modelEntry) bool { return !m.Edits })
	}
	if kind == "chat" {
		// A model that failed to load would fail again.
		models = slices.DeleteFunc(models, func(m modelEntry) bool { return m.state == "failed" })
		// Then studio.yaml's assistant.model, a cloud one while the cloud answers.
		if assistant := s.Assistant; assistant != nil && assistant.Model != "" {
			if radiance.CloudModel(assistant.Model) {
				if !assistant.CloudOut() && a.Access.Features["cloudModels"] && s.Cloud != nil && s.Cloud.Converse != nil {
					return assistant.Model, nil
				}
			} else if slices.ContainsFunc(models, func(m modelEntry) bool { return m.ID == assistant.Model }) {
				return assistant.Model, nil
			}
		}
		// Else a resident Radiance model, else any other.
		if i := slices.IndexFunc(models, func(m modelEntry) bool { return m.state == "resident" }); i >= 0 {
			return models[i].ID, nil
		}
		if len(models) > 0 {
			return models[0].ID, nil
		}
	}
	order := []string{"fast", "turbo", "standard", "quality"}
	switch tier {
	case "standard":
		order = []string{"standard", "quality"}
	case "turbo":
		order = []string{"turbo", "fast"}
	case "fast", "quality":
		order = []string{tier}
	}
	for _, want := range order {
		for _, m := range models {
			if m.Tier == want {
				return m.ID, nil
			}
		}
	}
	return "", plugin.ToolError{Message: fmt.Sprintf("No %s model fits; name one from models", kind)}
}

func (s services) models(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ Kind string }
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	models, err := s.catalogue(ctx, a, args.Kind)
	if err != nil {
		return nil, err
	}
	first := map[string]string{}
	for i, m := range models {
		guides, err := library.GuideTexts(ctx, s.Store, a, m.kin)
		if err != nil {
			return nil, err
		}
		key := strings.Join(guides, "\x00")
		if id, seen := first[key]; seen && key != "" {
			guides = []string{"Same as " + id}
		} else {
			first[key] = m.ID
		}
		models[i].Guides = guides
	}
	return models, nil
}

type queuedJob struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Model  string `json:"model"`
	Status string `json:"status"`
	Prompt string `json:"prompt,omitempty"`
	// EstimatedSeconds is how long the job should run once it starts, from the account's recent
	// runs of its model.
	EstimatedSeconds *float64 `json:"estimatedSeconds,omitempty"`
}

// queued reports jobs a tool queued with their estimates and the gallery their results join.
func (s services) queued(ctx context.Context, a store.Account, jobs []store.Job) (map[string]any, error) {
	out := make([]queuedJob, 0, len(jobs))
	history := map[[3]string][]store.JobTiming{}
	gallery := "/images"
	for _, job := range jobs {
		key := [3]string{job.Kind, string(job.Provider), job.Model}
		if _, ok := history[key]; !ok {
			timings, err := s.Store.RecentTimings(ctx, a.ID, job.Kind, job.Provider, job.Model)
			if err != nil {
				return nil, err
			}
			history[key] = timings
		}
		entry := queuedJob{ID: job.ID, Kind: job.Kind, Model: job.Model, Status: job.Status, Prompt: job.Prompt}
		if seconds, ok := store.ExpectedSeconds(job.Request, history[key]); ok {
			entry.EstimatedSeconds = &seconds
		}
		if job.Kind == "video" {
			gallery = "/videos"
		}
		out = append(out, entry)
	}
	return map[string]any{"jobs": out, "gallery": gallery,
		"note": "Queued: results arrive in the user's Studio gallery, which gallery links to. Don't poll; read a job with queue only when asked."}, nil
}

func (s services) reuse(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		IDs      []int64        `json:"ids"`
		Mode     string         `json:"mode"`
		Prompt   *string        `json:"prompt"`
		Model    string         `json:"model"`
		Kind     string         `json:"kind"`
		Count    int            `json:"count"`
		Settings store.Settings `json:"settings"`
		Enhance  string         `json:"enhance"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	r := queue.Reuse{Prompt: args.Prompt, Model: args.Model, Kind: args.Kind, Count: args.Count, Settings: args.Settings, Enhance: args.Enhance}
	switch args.Mode {
	case "", "again":
	case "same_seed":
		r.SameSeed = true
	case "reference":
		r.Reference = true
	default:
		return nil, invalid("choose again, same_seed or reference")
	}
	jobs, skipped, err := s.Queue.Recreate(ctx, a, args.IDs, r)
	if err != nil {
		return nil, err
	}
	out, err := s.queued(ctx, a, jobs)
	if err == nil && len(skipped) > 0 {
		out["skipped"] = skipped
	}
	return out, err
}

func (s services) upscale(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID    int64 `json:"id"`
		Scale int   `json:"scale"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	source, err := s.Store.Media(ctx, a.ID, args.ID)
	if err != nil {
		return nil, invalid("choose an image or video in the gallery")
	}
	options, err := s.Queue.UpscaleOptions(ctx, a)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(options.Engines, func(e queue.UpscaleEngine) bool { return source.Kind != "video" || e.Videos })
	if i < 0 {
		return nil, invalid("no upscaler is available for this item")
	}
	request := json.RawMessage("{}")
	if args.Scale != 0 {
		request = json.RawMessage(`{"scale":` + strconv.Itoa(args.Scale) + `}`)
	}
	job, err := s.Queue.Admit(ctx, a, store.Job{Kind: "upscale", Model: options.Engines[i].ID, Request: request, ParentID: &args.ID})
	if err != nil {
		return nil, err
	}
	return s.queued(ctx, a, []store.Job{job})
}
