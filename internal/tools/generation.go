package tools

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A generate call queues at most 100 jobs and 500 results.
const (
	maxToolJobs    = 100
	maxToolResults = 500
)

// LoRASchema is the tool argument that names LoRAs.
const LoRASchema = `"loras":{"type":"array","description":"The LoRAs it runs with, from the loras tool for the model; [] for none.","items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string"},"strength":{"type":"number","description":"Omit for its Library default."}},"required":["name"]}}`

// LoRAArgument is a LoRA as a tool names it, at its Library strength unless it gives one.
type LoRAArgument struct {
	Name     string   `json:"name"`
	Strength *float64 `json:"strength,omitempty"`
}

// reuseSettings are the settings reuse changes, their LoRAs named as generate's are.
type reuseSettings struct {
	store.Settings
	LoRAs []LoRAArgument `json:"loras"`
}

type generateArgs struct {
	Prompt          string         `json:"prompt,omitempty"`
	Prompts         []string       `json:"prompts,omitempty"`
	Kind            string         `json:"kind,omitempty"`
	Models          []string       `json:"models,omitempty"`
	Recipe          string         `json:"recipe,omitempty"`
	RecipeClosest   bool           `json:"recipe_closest,omitempty"`
	RecipeLoRAs     bool           `json:"recipe_loras_only,omitempty"`
	Tier            string         `json:"tier,omitempty"`
	Count           int            `json:"count,omitempty"`
	Total           int            `json:"total,omitempty"`
	NegativePrompt  string         `json:"negative_prompt,omitempty"`
	References      []int64        `json:"references,omitempty"`
	Characters      []string       `json:"characters,omitempty"`
	Roles           []string       `json:"roles,omitempty"`
	Muted           []int64        `json:"muted,omitempty"`
	Mask            string         `json:"mask,omitempty"`
	Song            int64          `json:"song,omitempty"`
	LoRAs           []LoRAArgument `json:"loras,omitempty"`
	Aspect          string         `json:"aspect,omitempty"`
	Resolution      string         `json:"resolution,omitempty"`
	Size            string         `json:"size,omitempty"`
	Seconds         float64        `json:"seconds,omitempty"`
	Seed            *int64         `json:"seed,omitempty"`
	Steps           int            `json:"steps,omitempty"`
	Guidance        *float64       `json:"guidance,omitempty"`
	Strength        *float64       `json:"strength,omitempty"`
	Sampler         string         `json:"sampler,omitempty"`
	Scheduler       string         `json:"scheduler,omitempty"`
	Settings        store.Settings `json:"settings,omitzero"`
	Title           string         `json:"title,omitempty"`
	Notes           string         `json:"notes,omitempty"`
	Titles          []string       `json:"titles,omitempty"`
	Enhance         string         `json:"enhance,omitempty"`
	EnhanceAddOns   *[]string      `json:"enhance_add_ons,omitempty"`
	Upscale         int            `json:"upscale,omitempty"`
	UpscaleStrength *float64       `json:"upscale_strength,omitempty"`
	Speed           string         `json:"speed,omitempty"`
	DryRun          bool           `json:"dry_run,omitempty"`
}

// enhanceSchema is the enhance argument of the tools that queue prompts, each saying what leaving it out does.
const enhanceSchema = `"enhance":{"type":"string","description":"%s; guides only adapts the prompt's form to each model's prompting guide, keeping its scene; or an Improve Prompt style: improve:tidy, improve:enhance, improve:creative, or another improve style ID from library."},
"enhance_add_ons":{"type":"array","items":{"type":"string"},"description":"Enhance add-ons (run alone when enhance is off): guides (default), negative, or an improve add-on style ID from library."}`

// recipeSchema is the recipe argument of the tools that run one.
const recipeSchema = `"recipe":{"type":"string","description":"A saved recipe's name from recipes, only when asked: its model, LoRAs and settings, instead of naming a model; one without a model is LoRAs for the model named or the usual one; other arguments change it."},
"recipe_closest":{"type":"boolean","description":"Run the recipe's closest replacement where something it uses is gone, only once the user agrees."},
"recipe_loras_only":{"type":"boolean","description":"Take only the recipe's LoRAs, not its model or settings."}`

// The resolutions a call may name: a clip's short side, and an image's scale.
var (
	clipResolutions = []string{"480p", "720p", "1080p"}
	imageTiers      = []string{"1K", "2K", "4K"}
)

// generateSchema is generate's arguments. Its prompts come last, after how many images they make: a
// model writes arguments in this order, and Chat queues each prompt as it is written.
var generateSchema = `"kind":{` + plugin.Enum(store.Kinds...) + `,"description":"Output kind; defaults to image."},
"models":{"type":"array","items":{"type":"string"},"maxItems":10,"description":"Model IDs or names from models (each runs every prompt, at its stock resolution unless sized). Omit for account default, tier, or LoRA-matched model."},
` + recipeSchema + `,
"tier":{` + plugin.Enum(queue.Speeds...) + `,"description":"Run the user's Fast or Quality model without naming one: for images fast is Draft (about 1K) and quality is Quality (the model's stock resolution). Omit for the account default, else Draft; ignored when models is set."},
"count":{"type":"integer","minimum":1,"maximum":500,"description":"Results per prompt and model (at most 500 per call); omit for the account default."},
"title":{"type":"string","description":"Short Title Case subject name grouping these results; reuse to add to a group."},
"notes":{"type":"string","maxLength":2000,"description":"One or two sentences on what this group explores, shown in the gallery."},
"titles":{"type":"array","items":{"type":"string"},"maxItems":100,"description":"Per-prompt result titles, in the order of prompts; the results stay in the call's group, which title names."},
"negative_prompt":{"type":"string","description":"What to keep out of the result."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery IDs to edit from or reference."},
"characters":{"type":"array","items":{"type":"string"},"maxItems":4,"description":"Saved character names from characters (prepends each appearance and attaches their pictures where the model takes references)."},
"roles":{"type":"array","items":{"enum":["start","end","reference","video","audio"]},"description":"Video reference roles in order; omit for a start frame."},
"muted":{"type":"array","items":{"type":"integer"},"description":"Video reference IDs to send without audio."},
"mask":{"enum":["subject","background"],"description":"Edit only the first reference's subject or background (where supported)."},
"upscale":{"enum":[2,4],"description":"Upscale each image when finished."},
"upscale_strength":{"type":"number","minimum":0,"maximum":1,"description":"With upscale: lower blends the original back in, softening over-sharpened detail, on an upscaler that takes it; omit for the account's own, else 1."},
"speed":{` + plugin.Enum(store.Speeds...) + `,"description":"Scheduling priority: full-speed (exclusive), side-by-side (background beside local text), or automatic."},
"song":{"type":"integer","description":"Gallery audio or video ID used as soundtrack (where supported)."},
"loras":{"type":"array","maxItems":8,"description":"LoRAs from loras, only when asked.","items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string","description":"LoRA name from loras."},"strength":{"type":"number","minimum":-2,"maximum":2,"description":"Override strength (0 omits it; omit for LoRA default)."}},"required":["name"]}},
"aspect":{"type":"string","description":"Aspect ratio such as 16:9."},
"resolution":{` + plugin.Enum(slices.Concat(clipResolutions, imageTiers)...) + `,"description":"Native video scale or higher image resolution (where supported)."},
"dry_run":{"type":"boolean","description":"Validate and preview what would queue without queueing."},
"size":{"type":"string","description":"Exact WIDTHxHEIGHT (overrides aspect, resolution and Draft's 1K; within model minPixels, maxPixels and sizeMultiple; a video gets the nearest size its model makes)."},
"seconds":{"type":"number","minimum":0,"description":"Video or audio duration in seconds."},
"seed":{"type":"integer","minimum":-1,"description":"Fixed seed, or -1 for random."},
"steps":{"type":"integer","minimum":1,"description":"Sampling steps; omit for model default."},
"guidance":{"type":"number","description":"Guidance scale; omit for model default."},
"strength":{"type":"number","exclusiveMinimum":0,"maximum":1,"description":"Edit strength from the first reference (where supported)."},
"sampler":{"type":"string","description":"Sampler supported by the model."},
"scheduler":{"type":"string","description":"Scheduler supported by the model."},
"settings":{"type":"object","description":"Extra model settings by Studio name (e.g. quality, background, feather, instructions, voice); named arguments above take precedence."},
"prompt":{"type":"string","description":"One finished, standalone prompt (never referring to earlier prompts or turns)."},
"total":{"type":"integer","minimum":1,"description":"When one request is split across calls, how many images it makes in all; give the same total in each."},
"prompts":{"type":"array","items":{"type":"string"},"maxItems":100,"description":"Several distinct, standalone prompts."}`

func (s services) generationTools() map[string]plugin.Tool {
	ids := `"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":50,"description":"Gallery item IDs."}`
	modelsDesc := "List available Radiance models"
	source := ""
	if s.enabled("cloud") {
		modelsDesc, source = "List available Radiance and cloud models", "source (local or cloud), "
	}
	modelsDesc += " with capabilities, " + source + "family (models of one share LoRAs and a prompting guide), tier (fast or quality), account defaults, and used and lastUsedAt: how many of the account's gallery items each made and when it last did, so finding unused models needs no search. Models the user's taste never uses are left out, as generate refuses them. generate adapts prompts to each model's prompting guide by itself, so ask for guides only to read them."
	return map[string]plugin.Tool{
		"generate": {Title: "Generate", Mutates: true, InputSchema: plugin.Schema(fmt.Sprintf(enhanceSchema, "Omit to adapt the prompt for each model whose prompting guide you haven't been given; off runs it word for word, as to compare models on one prompt")+","+generateSchema, ""), Call: s.generate,
			Description: "Queue image, video or audio generation from finished prompts on one or more models, with optional references, LoRAs and settings. Returns queued jobs and result links."},
		"characters": {Title: "Characters", Mutates: true, Call: s.characters, InputSchema: plugin.Schema(`
"action":{"enum":["list","save","cards"],"description":"list (default), save by name (omitted fields keep their values), or cards (prompts and guide for building reference pictures)."},
"name":{"type":"string","maxLength":80,"description":"save: character name."},
"new_name":{"type":"string","maxLength":80,"description":"save: rename character to this."},
"appearance":{"type":"string","maxLength":2000,"description":"save: lasting appearance description."},
"face":{"type":"integer","description":"save: face picture gallery ID (0 clears)."},
"body":{"type":"integer","description":"save: full-body picture gallery ID (0 clears)."},
"scene":{"type":"integer","description":"save: scene picture gallery ID (0 clears)."},
"angle":{"type":"integer","description":"save: three-quarter picture gallery ID (0 clears)."},
"expressions":{"type":"integer","description":"save: expressions sheet gallery ID (0 clears)."},
"turnaround":{"type":"integer","description":"save: turnaround sheet gallery ID (0 clears)."}`, ""),
			Description: "List or save reusable characters (pass their names to generate's characters argument), or fetch reference-card prompts with action cards."},
		"delete_character": {Title: "Delete Character", Mutates: true, Destructive: true, MCPOnly: true, Call: s.deleteCharacter,
			InputSchema: plugin.Schema(`"name":{"type":"string","description":"The character."}`, `"name"`),
			Description: "Delete a saved character; their pictures stay in the gallery. Only when the user asks."},
		"reuse": {Title: "Reuse Result", Mutates: true, Call: s.reuse, InputSchema: plugin.Schema(ids+`,
"set":{"type":"integer","description":"Instead of ids: a result set's ID, to run each of its items again, one result each."},
"only":{"enum":["disliked"],"description":"set: only its disliked items."},
"add":{"type":"string","description":"Text to add to the end of each item's prompt."},
"swap":{"type":"object","additionalProperties":false,"description":"Replace from with to in each item's prompt.","properties":{"from":{"type":"string"},"to":{"type":"string"}},"required":["from","to"]},
"mode":{"enum":["again","same_seed","reference"],"description":"again: new seed; same_seed: keep the seed; reference: use the item as a reference image."},
"prompt":{"type":"string","description":"A revised finished prompt."},
"model":{"type":"string","description":"Recreate on another model."},
`+recipeSchema+`,
"kind":{`+plugin.Enum(store.Kinds...)+`,"description":"What the other model makes."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(store.MaxImageCount)+`,"description":"Results per item for this request; omit to keep each item's own."},
"settings":{"type":"object","description":"Settings to change, by Studio's names: steps, guidance, negative, seed, size, seconds, count, sampler, scheduler, quality, background, loras as [{name, strength}] in place of the item's own, so list those to keep, or [] for none."}`+","+fmt.Sprintf(enhanceSchema, "off (default) runs the prompt as written"), ""),
			Description: "Run gallery items, or a whole result set, again: with a new seed, the same seed, a revised or adjusted prompt, other LoRAs, on another model, or as a reference image. An edit or animated clip keeps its source picture, so one whose source is deleted is skipped. To try a LoRA, keep the seed."},
		"upscale": {Title: "Upscale", Mutates: true, Call: s.upscale, InputSchema: plugin.Schema(`"id":{"type":"integer","description":"Gallery image or video ID."},
"scale":{"enum":[2,4],"description":"How many times larger; omit for 2. The upscaler's card limits what it reaches."},
"strength":{"type":"number","minimum":0,"maximum":1,"description":"Lower blends the original back in, softening over-sharpened detail, on an upscaler that takes it; omit for the account's own, else 1."}`, `"id"`),
			Description: "Queue an upscale of a gallery image or video with the account's default upscaler. Returns the queued job; the larger result arrives in the background."},
		"models": {Title: "Models", Call: s.models, InputSchema: plugin.Schema(`"kind":{`+plugin.Enum(append(slices.Clone(store.Kinds), "chat")...)+`,"description":"Only models of this kind."},
"guides":{"type":"boolean","description":"Also return each model's full prompting guide, which is long (default false). Only to read or explain a guide."}`, ""),
			Description: modelsDesc},
	}
}

func (s services) generate(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args generateArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	speed, ok := store.SpeedOf(args.Speed)
	if !ok {
		return nil, invalid("choose a speed of automatic, full-speed or side-by-side")
	}
	prompts := args.Prompts
	if args.Prompt != "" {
		prompts = append([]string{args.Prompt}, prompts...)
	}
	if len(prompts) == 0 || len(prompts) > maxToolJobs {
		return nil, invalid(fmt.Sprintf("give one to %d prompts per call; queue the rest in further calls", maxToolJobs))
	}
	batch, _ := ctx.Value(batchKey{}).(batchCall)
	if batch.check > 0 {
		// The prompts come later, each checked as it queues.
		prompts = slices.Repeat([]string{"A picture"}, batch.check)
	}
	mcp := queue.From(ctx).Kind == "mcp"
	if mcp {
		if problem := promptProblem(prompts); problem != "" {
			return nil, invalid(problem)
		}
	}
	// Check prompts individually so a multi-prompt batch queues valid items and reports only the
	// rejected ones, instead of throwing away a whole batch when one prompt fails validation.
	type rejectedPrompt struct {
		Prompt int    `json:"prompt"`
		Title  string `json:"title,omitempty"`
		Reason string `json:"reason"`
	}
	var rejected []rejectedPrompt
	var refused error
	if batch.check == 0 && len(prompts) > 1 {
		validPrompts := make([]string, 0, len(prompts))
		validTitles := make([]string, 0, len(args.Titles))
		for i, prompt := range prompts {
			var title string
			if i < len(args.Titles) {
				title = strings.TrimSpace(args.Titles[i])
			}
			var problem string
			if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 {
				problem = "each prompt must be non-empty text under 16 KiB"
			} else if err := s.wanted(ctx, a, true, prompt); err != nil {
				if !errors.Is(err, plugin.ErrToolArguments) {
					return nil, err
				}
				problem = strings.TrimPrefix(err.Error(), plugin.ErrToolArguments.Error()+": ")
			}
			if problem != "" {
				rejected = append(rejected, rejectedPrompt{Prompt: i + 1, Title: title, Reason: problem})
				continue
			}
			validPrompts = append(validPrompts, prompt)
			if len(args.Titles) > 0 {
				validTitles = append(validTitles, title)
			}
		}
		if len(validPrompts) == 0 {
			// Every prompt failed: return the combined Taste refusal (paired with LoRA errors below) or first problem.
			if refused = s.wanted(ctx, a, true, prompts...); refused != nil && !errors.Is(refused, plugin.ErrToolArguments) {
				return nil, refused
			}
			if refused == nil && len(rejected) > 0 {
				return nil, invalid(rejected[0].Reason)
			}
		} else if len(rejected) > 0 {
			prompts = validPrompts
			if len(args.Titles) > 0 {
				args.Titles = validTitles
			}
		}
	} else if batch.check == 0 {
		// Single-prompt call: a prompt Taste refuses is refused with the LoRAs' strengths below.
		refused = s.wanted(ctx, a, true, prompts...)
		if refused != nil && !errors.Is(refused, plugin.ErrToolArguments) {
			return nil, refused
		}
	}
	if err := s.settle(ctx, a, &args); err != nil {
		return nil, err
	}
	characters, err := s.cast(ctx, a, args.Characters)
	if err != nil {
		return nil, err
	}
	asked := slices.Clone(prompts)
	for i := range prompts {
		for _, character := range slices.Backward(characters) {
			prompts[i] = character.Prompt(prompts[i])
		}
	}
	pictures := store.CharacterReferences(characters)
	if !slices.Contains(store.Kinds, args.Kind) || args.Count < 0 || args.Count > maxToolResults || len(args.Models) > 10 {
		return nil, invalid(fmt.Sprintf("choose image, video or audio, up to ten models and a count up to %d", maxToolResults))
	}
	if len(args.Notes) > 2000 {
		return nil, invalid("keep notes within 2,000 characters")
	}
	if len(args.Title) > store.MaxTitle || slices.ContainsFunc(args.Titles, func(title string) bool { return len(title) > store.MaxTitle }) {
		return nil, invalid(fmt.Sprintf("keep each title to %d bytes", store.MaxTitle))
	}
	if len(args.Models) == 0 && args.Tier != "" && queue.SpeedOf(args.Tier) == "" {
		return nil, invalid("choose a tier of " + strings.Join(queue.Speeds, " or "))
	}
	// A call is one run, named by its title: calls with the same title join across a conversation, and
	// untitled ones join the turn's run. A prompt's own title names only its results.
	from, run := queue.From(ctx), queue.Run(ctx)
	scope := from.Ref
	if run == "" {
		scope = "call:" + rand.Text()
		run = scope
	}
	title := strings.TrimSpace(args.Title)
	if title != "" {
		run = scope + "/" + strings.ToLower(title)
	}
	draft := false
	if len(args.Models) == 0 && args.Kind == "image" {
		var err error
		if draft, err = s.drafts(ctx, a, args, len(pictures) > 0); err != nil {
			return nil, err
		}
	}
	models, switched := args.Models, false
	if batch.Batch != nil && batch.models != nil {
		models, switched = slices.Clone(batch.models), batch.switched
	} else if len(models) == 0 {
		model, moved, err := s.unnamedModel(ctx, a, args, len(pictures) > 0)
		if err != nil {
			return nil, err
		}
		models, switched = []string{model}, moved
	}
	cards := map[string]queue.Capabilities{}
	var entries []modelEntry
	local := slices.ContainsFunc(models, func(m string) bool { return s.Queue.ProviderOf(args.Kind, m) != store.ProviderCloud })
	if args.Aspect != "" || args.Resolution != "" || args.Kind == "image" || local {
		var err error
		entries, err = s.catalogue(ctx, a, args.Kind)
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			cards[entry.ID] = entry.Capabilities
		}
		for i, model := range models {
			models[i] = modelID(entries, model)
		}
		if err := s.served(ctx, a, entries, args.Kind, models); err != nil {
			return nil, err
		}
	}
	if s.Cloud != nil && s.Cloud.Generation != nil {
		for _, model := range models {
			if _, ok := cards[model]; !ok {
				if card, ok := s.Cloud.Generation(model); ok {
					cards[model] = card
				}
			}
		}
	}
	count := max(1, args.Count)
	if args.Count == 0 && args.Kind == "image" {
		var err error
		if count, err = s.Store.ImageCount(ctx, a.ID); err != nil {
			return nil, err
		}
	}
	var mask string
	if args.Mask != "" {
		if args.Mask != "subject" && args.Mask != "background" || args.Kind != "image" || len(args.References) == 0 {
			return nil, invalid("choose a mask of subject or background, for an image with a reference")
		}
		if batch.Batch != nil && batch.mask != "" {
			mask = batch.mask
		} else if !args.DryRun && refused == nil && batch.check == 0 {
			var err error
			if mask, err = s.mask(ctx, a, args); err != nil {
				return nil, err
			}
			if batch.Batch != nil {
				batch.mask = mask
			}
		}
	}
	enhance := map[string]string{}
	if batch.check == 0 && refused == nil {
		if enhance, err = s.adapting(ctx, a, args, entries, models); err != nil {
			return nil, err
		}
	}
	jobs := []store.Job{}
	results := 0
	var dropped []string
	type planned struct {
		Model   string `json:"model"`
		Size    string `json:"size,omitempty"`
		Jobs    int    `json:"jobs"`
		Results int    `json:"results"`
	}
	plan := []planned{}
	for _, model := range models {
		settings, left, err := s.requestSettings(ctx, args, model, cards[model])
		if refused != nil && plugin.Rule(err) == "lora strength" {
			reason := func(err error) string { return strings.TrimPrefix(err.Error(), plugin.ErrToolArguments.Error()+": ") }
			return nil, plugin.Ruled{Rule: "taste, lora strength", Err: invalid(reason(refused) + "; " + reason(err))}
		}
		if err != nil {
			return nil, err
		}
		settings.References = withPictures(args.Kind, settings.References, pictures, cards[model])
		if draft {
			settings.Size = draftSize(args, settings, cards[model])
		}
		if err := s.wantedSettings(ctx, a, model, settings, cards[model]); err != nil {
			return nil, err
		}
		dropped = append(dropped, left...)
		plan = append(plan, planned{Model: model, Size: settings.Size, Jobs: -len(jobs), Results: -results})
		kind, provider := args.Kind, s.Queue.ProviderOf(args.Kind, model)
		if provider != store.ProviderCloud {
			if err := s.fitLoRAs(ctx, model, settings.LoRAs); err != nil {
				return nil, err
			}
		}
		// A local image job makes up to store.MaxImageCount results; a cloud or video job makes one.
		perJob := 1
		if kind == "image" && provider != store.ProviderCloud {
			perJob = store.MaxImageCount
		}
		for i, prompt := range prompts {
			if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 {
				return nil, invalid("each prompt must be non-empty text under 16 KiB")
			}
			in := store.JobInput{Settings: settings, Prompt: prompt, Enhance: cmp.Or(args.Enhance, enhance[model]), EnhanceAddOns: args.EnhanceAddOns, Mask: mask, Speed: speed}
			switch args.Upscale {
			case 0:
			case 2, 4:
				in.UpscaleAfter, in.UpscaleSize = true, strconv.Itoa(args.Upscale)+"x"
			default:
				return nil, invalid("choose an upscale of 2 or 4")
			}
			in.UpscaleStrength = args.UpscaleStrength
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
				if args.Characters != nil {
					job.Characters = store.CharacterIDs(characters)
				}
				if len(characters) > 0 {
					names := make([]string, len(characters))
					for i, character := range characters {
						names[i] = character.Name
					}
					job.History = s.Queue.Beginning(ctx, asked[i], settings.Negative).
						With(store.PromptStep{Step: store.StepCharacters, Detail: strings.Join(names, ", "), Prompt: prompt, Negative: settings.Negative})
				}
				if i < len(args.Titles) {
					job.ResultTitle = strings.TrimSpace(args.Titles[i])
				}
				job.Run, job.SetTitle, job.SetNotes = run, cmp.Or(title, queue.RunTitle(ctx)), args.Notes
				if switched {
					job = s.Queue.Switched(job, "", "")
				}
				jobs = append(jobs, job)
				results += n
			}
		}
		plan[len(plan)-1].Jobs += len(jobs)
		plan[len(plan)-1].Results += results
	}
	if refused != nil {
		return nil, refused
	}
	allJobs, allResults := len(jobs), results
	if batch.Batch != nil {
		allJobs, allResults = allJobs+len(batch.jobs), allResults+batch.results
	}
	if allJobs > maxToolJobs || allResults > maxToolResults {
		return nil, invalid(fmt.Sprintf("that is %d jobs and %d results; one call makes at most %d jobs and %d results, so queue the rest in further calls", allJobs, allResults, maxToolJobs, maxToolResults))
	}
	if batch.check > 0 {
		images := 0
		if args.Kind == "image" {
			images = max(queue.Total(ctx, results), args.Total)
		}
		for _, model := range models {
			at := slices.IndexFunc(jobs, func(j store.Job) bool { return j.Model == model })
			if err := s.Queue.CheckBatch(ctx, a, jobs[at], images); errors.Is(err, queue.ErrUnknownModel) {
				return nil, unknownModels(err, entries, args.Kind, models)
			} else if err != nil {
				return nil, err
			}
		}
		// The first prompts draft with the rest.
		queue.WithTotal(ctx, images)
		batch.models, batch.switched = models, switched
		return map[string]any{}, nil
	}
	if args.DryRun {
		out := map[string]any{"dryRun": true, "plan": plan}
		if len(dropped) > 0 {
			out["dropped"] = dropped
		}
		if len(rejected) > 0 {
			out["rejected"] = rejected
		}
		return out, nil
	}
	key := fmt.Sprintf("%p/%d/%s/%s", s.Store, a.ID, queue.Run(ctx), raw)
	if batch.Batch != nil {
		key += "/" + strconv.Itoa(batch.copy)
	}
	if earlier, ok := recentGenerates.get(key); ok {
		if batch.Batch == nil {
			return earlier.result, nil
		}
		batch.jobs = append(batch.jobs, earlier.jobs...)
		return s.queued(ctx, a, batch.jobs)
	}
	if args.Total > 0 {
		ctx = queue.WithTotal(ctx, args.Total)
	}
	admit := s.Queue.AdmitBatch
	if batch.Batch != nil {
		admit = s.Queue.AdmitRecorded
	}
	if err := admit(ctx, a, jobs, batch.record()); errors.Is(err, queue.ErrUnknownModel) {
		return nil, unknownModels(err, entries, args.Kind, models)
	} else if err != nil {
		return nil, err
	}
	shown := jobs
	if batch.Batch != nil {
		// The jobs are saved, so they count even if what follows fails.
		batch.jobs, batch.results = append(batch.jobs, jobs...), batch.results+results
		shown = batch.jobs
	}
	out, err := s.queued(ctx, a, shown)
	if err != nil {
		return nil, err
	}
	if len(dropped) > 0 {
		out["dropped"] = dropped
	}
	if len(rejected) > 0 {
		out["rejected"] = rejected
	}
	if mcp {
		if out["guides"], err = s.newGuides(ctx, a, entries, args.Kind, models); err != nil {
			return nil, err
		}
		if len(out["guides"].(map[string]string)) == 0 {
			delete(out, "guides")
		}
	}
	recentGenerates.put(key, recentCall{result: out, jobs: jobs})
	return out, nil
}

// settle applies a generate call's recipe, its model, kind and settings under those the call names,
// and the kind of a call that names none.
func (s services) settle(ctx context.Context, a store.Account, args *generateArgs) error {
	if args.Recipe != "" {
		recipe, err := library.RecipeNamed(ctx, s.Services, a, args.Recipe, args.RecipeClosest, args.RecipeLoRAs)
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
	args.Kind = cmp.Or(args.Kind, "image")
	// A class named as the model, as preferences may show one, is its tier.
	if len(args.Models) == 1 && store.IsSpeed(args.Models[0]) {
		args.Models, args.Tier = nil, args.Models[0]
	}
	return nil
}

// cast are the saved characters a call names.
func (s services) cast(ctx context.Context, a store.Account, names []string) ([]store.Character, error) {
	if len(names) > queue.MaxReferences {
		return nil, invalid(fmt.Sprintf("name at most %d characters", queue.MaxReferences))
	}
	out := make([]store.Character, len(names))
	for i, name := range names {
		var err error
		if out[i], err = s.character(ctx, a, name); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// unnamedModel is the model of a settled generate call that names none, pictured where its
// characters have pictures, and whether it switched from a default Radiance no longer serves.
func (s services) unnamedModel(ctx context.Context, a store.Account, args generateArgs, pictured bool) (string, bool, error) {
	kind := args.Kind
	if kind == "image" && (len(args.References) > 0 || pictured) {
		kind = "edit"
	}
	pick := s.pickModel
	if args.Tier == "" && args.Kind == "image" {
		pick = s.startModel
	}
	model, moved, err := pick(ctx, a, kind, args.Tier)
	// Without a model that takes their pictures, characters keep to their appearance in words.
	if err != nil && kind == "edit" && len(args.References) == 0 {
		kind = "image"
		model, moved, err = pick(ctx, a, kind, args.Tier)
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
func (s services) drafts(ctx context.Context, a store.Account, args generateArgs, pictured bool) (bool, error) {
	if args.Tier != "" {
		return queue.SpeedOf(args.Tier) == store.SpeedFast, nil
	}
	kind := "image"
	if len(args.References) > 0 || pictured {
		kind = "edit"
	}
	defaults, err := s.defaults(ctx, a)
	return cmp.Or(defaults.of(kind), store.SpeedFast) == store.SpeedFast, err
}

// startModel is pickModel for new images: with no default chosen they start on Fast, and a class with
// no model that fits, as an edit's may have none, gives way to the other, then to Studio's own pick.
func (s services) startModel(ctx context.Context, a store.Account, kind, tier string) (string, bool, error) {
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return "", false, err
	}
	chosen := cmp.Or(defaults.of(kind), store.SpeedFast)
	if !store.IsSpeed(chosen) {
		return s.pickModel(ctx, a, kind, tier)
	}
	for _, speed := range slices.Concat([]string{chosen}, queue.Speeds) {
		if model, switched, err := s.pickClass(ctx, a, kind, speed, defaults); err == nil {
			return model, switched, nil
		}
	}
	return s.pickFrom(ctx, a, kind, "")
}

// draftSize is the size a draft runs at on a model: about 1K where it is Fast and the call sizes nothing
// itself. An edit in no named shape keeps its picture's.
func draftSize(args generateArgs, settings store.Settings, card queue.Capabilities) string {
	if card.Speed != store.SpeedFast || args.Size != "" || args.Resolution != "" || args.Settings.Size != "" || args.Settings.Resolution != "" {
		return settings.Size
	}
	if args.Aspect != "" {
		// requestSettings has refused one that doesn't read.
		ratio, _ := queue.Ratio(shapeOf(args.Aspect))
		return card.Draft(ratio)
	}
	if len(settings.References) > 0 || settings.Aspect != "" {
		return settings.Size
	}
	return card.Draft(0)
}

// GenerateModel is the ID of the model a generate call with these arguments runs on, the first
// where it names several, for what Chat readies before the call: its scenes' guide and its model.
func GenerateModel(ctx context.Context, s plugin.Services, a store.Account, raw json.RawMessage) (string, error) {
	var args generateArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return "", err
	}
	core := services{s}
	if err := core.settle(ctx, a, &args); err != nil {
		return "", err
	}
	if len(args.Models) > 0 {
		return Model(ctx, s, a, args.Kind, args.Models[0])
	}
	characters, err := core.cast(ctx, a, args.Characters)
	if err != nil {
		return "", err
	}
	model, _, err := core.unnamedModel(ctx, a, args, len(store.CharacterReferences(characters)) > 0)
	return model, err
}

// overRecipe is a recipe's settings with the ones a call names over them; a shape it names replaces
// the recipe's.
func overRecipe(recipe, named store.Settings, shaped bool) (store.Settings, error) {
	if shaped || named.Size != "" || named.Aspect != "" || named.Resolution != "" {
		recipe.Size, recipe.Aspect, recipe.Resolution = "", "", ""
	}
	recipe.LoRAs = slices.Clone(recipe.LoRAs)
	changes, err := json.Marshal(named)
	if err != nil {
		return recipe, err
	}
	return recipe, json.Unmarshal(changes, &recipe)
}

// mask paints the first reference's subject, or everything but it, as a job's mask: a data URL of
// a picture its size, white where the model repaints.
func (s services) mask(ctx context.Context, a store.Account, args generateArgs) (string, error) {
	if args.Mask != "subject" && args.Mask != "background" || args.Kind != "image" || len(args.References) == 0 {
		return "", invalid("choose a mask of subject or background, for an image with a reference")
	}
	item, err := s.Store.Media(ctx, a.ID, args.References[0])
	if err != nil || item.Kind != "image" {
		return "", queue.ErrReference
	}
	file, err := s.Media.Open(item, false)
	if err != nil {
		return "", err
	}
	defer file.Close()
	picture, err := io.ReadAll(file)
	if err != nil {
		return "", err
	}
	grey, err := s.Radiance.SubjectMask(ctx, s.Store, a, picture, item.MIME)
	if errors.Is(err, radiance.ErrNoMaskModel) {
		return "", invalid("no model here can find a picture's subject, so mask isn't available")
	}
	if errors.Is(err, radiance.ErrMaskModelGone) {
		return "", invalid(err.Error())
	}
	if err != nil {
		return "", err
	}
	subject, err := png.Decode(bytes.NewReader(grey))
	if err != nil {
		return "", err
	}
	bounds := subject.Bounds()
	out := image.NewGray(image.Rect(0, 0, item.Width, item.Height))
	for y := range item.Height {
		for x := range item.Width {
			v := color.GrayModel.Convert(subject.At(bounds.Min.X+x*bounds.Dx()/item.Width, bounds.Min.Y+y*bounds.Dy()/item.Height)).(color.Gray).Y
			if args.Mask == "background" {
				v = 255 - v
			}
			out.SetGray(x, y, color.Gray{Y: v})
		}
	}
	var data bytes.Buffer
	if err := png.Encode(&data, out); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes()), nil
}

type typedKey struct{}

// WithTyped marks a call under ctx as the person's own run of it, whose prompts Taste's Always and
// Never words don't cover.
func WithTyped(ctx context.Context) context.Context {
	return context.WithValue(ctx, typedKey{}, true)
}

// Typed reports whether a person gave a call its prompts, in Studio's own screens or by running a
// chat's call themselves, rather than an assistant.
func Typed(ctx context.Context) bool {
	return ctx.Value(typedKey{}) != nil || queue.From(ctx).Kind == ""
}

// wanted refuses prompts naming what the account's Taste never includes, and whole prompts (not a
// part added or swapped in) lacking what it always includes, so a chat rewrites them.
func (s services) wanted(ctx context.Context, a store.Account, whole bool, prompts ...string) error {
	if s.Taste == nil || s.Taste.Broken == nil || Typed(ctx) {
		return nil
	}
	// One refusal names every word broken in every prompt, with prompt numbers for batches so one
	// targeted rewrite fixes them all.
	var nevers, missings []string
	var neverAt, missingAt []string
	for i, prompt := range prompts {
		never, missing, err := s.Taste.Broken(ctx, a.ID, prompt)
		if err != nil {
			return err
		}
		nevers = append(nevers, never...)
		if len(prompts) > 1 {
			if q := quoted(never); len(q) > 0 {
				neverAt = append(neverAt, fmt.Sprintf("prompt %d: %s", i+1, strings.Join(q, ", ")))
			}
		}
		if whole {
			missings = append(missings, missing...)
			if len(prompts) > 1 {
				if q := quoted(missing); len(q) > 0 {
					missingAt = append(missingAt, fmt.Sprintf("prompt %d: %s", i+1, strings.Join(q, ", ")))
				}
			}
		}
	}
	var problems []string
	if nevers = quoted(nevers); len(nevers) > 0 {
		where := ""
		if len(neverAt) > 0 {
			where = " (" + strings.Join(neverAt, "; ") + ")"
		}
		problems = append(problems, "the user's taste never includes "+strings.Join(nevers, ", ")+where+"; rewrite the prompts without them")
	}
	if missings = quoted(missings); len(missings) > 0 {
		where := ""
		if len(missingAt) > 0 {
			where = " (" + strings.Join(missingAt, "; ") + ")"
		}
		problems = append(problems, "the user's taste always includes "+strings.Join(missings, ", ")+where+"; rewrite the prompts with them")
	}
	if len(problems) > 0 {
		return plugin.Ruled{Rule: "taste", Err: invalid(strings.Join(problems, "; "))}
	}
	return nil
}

// WantedSettings refuses a model, family, LoRA, LoRA role, shape, resolution or broad trait the
// account's Taste marks never, so Chat and MCP enforce every Never rule Dream enforces.
func WantedSettings(ctx context.Context, s plugin.Services, a store.Account, model string, settings store.Settings, card queue.Capabilities) error {
	return services{s}.wantedSettings(ctx, a, model, settings, card)
}

func (s services) wantedReuse(ctx context.Context, a store.Account, ids []int64, kind, model string, overrides store.Settings) error {
	if s.Taste == nil || s.Taste.Steering == nil {
		return nil
	}
	if len(ids) == 0 {
		if model != "" || len(overrides.LoRAs) > 0 || overrides.Size != "" {
			return s.wantedSettings(ctx, a, model, overrides, queue.Capabilities{})
		}
		return nil
	}
	var cards map[string]queue.Capabilities
	cardOf := func(m string) queue.Capabilities {
		if cards == nil {
			cards = map[string]queue.Capabilities{}
			if entries, err := s.catalogue(ctx, a, ""); err == nil {
				for _, e := range entries {
					cards[e.ID] = e.Capabilities
				}
			}
		}
		return cards[m]
	}
	for _, id := range ids {
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			return err
		}
		effKind, effModel := cmp.Or(kind, item.Kind), cmp.Or(model, item.Model)
		eff := overrides
		if effKind == item.Kind && effModel == item.Model {
			eff = item.Settings
			eff.LoRAs = slices.Clone(item.Settings.LoRAs)
			if eff.Size == "" && item.Width > 0 && item.Height > 0 {
				eff.Size = fmt.Sprintf("%dx%d", item.Width, item.Height)
			}
			if changes, err := json.Marshal(overrides); err == nil {
				_ = json.Unmarshal(changes, &eff)
			}
		}
		if err := s.wantedSettings(ctx, a, effModel, eff, cardOf(effModel)); err != nil {
			return err
		}
	}
	return nil
}

// never is what the account's Taste marks never, with the facts that say what it covers.
func (s services) never(ctx context.Context, a store.Account) (never taste.Side, facts taste.Facts, err error) {
	if s.Taste == nil || s.Taste.Steering == nil {
		return never, facts, nil
	}
	steering, err := s.Taste.Steering(ctx, a.ID, "")
	if err != nil {
		return never, facts, err
	}
	if len(steering.Never.Refs) > 0 && s.Taste.Facts != nil {
		facts, err = s.Taste.Facts(ctx)
	}
	return steering.Never, facts, err
}

// neverModel reports whether wantedSettings refuses a model whatever settings it runs with: itself,
// its family or one of its traits is marked never. Whether a run has LoRAs is no trait of the model.
func neverModel(never taste.Side, facts taste.Facts, model string) bool {
	if taste.HasFold(never.IDs("models"), model) {
		return true
	}
	if family := facts.Family(model); family != "" && taste.HasFold(never.IDs("families"), family) {
		return true
	}
	return slices.ContainsFunc(facts.ResultTraits(model, nil), func(trait string) bool {
		return trait != "no-loras" && taste.HasFold(never.IDs("traits"), trait)
	})
}

// wantedSettings refuses a model, family, LoRA, LoRA role, shape, resolution or broad trait the
// account's Taste marks never, so Chat and MCP enforce every Never rule Dream enforces.
func (s services) wantedSettings(ctx context.Context, a store.Account, model string, settings store.Settings, card queue.Capabilities) error {
	never, facts, err := s.never(ctx, a)
	if err != nil || len(never.Refs) == 0 {
		return err
	}
	var problems []string
	add := func(label, value string) {
		if value == "" {
			return
		}
		entry := label + " " + strconv.Quote(value)
		if !slices.Contains(problems, entry) {
			problems = append(problems, entry)
		}
	}
	if model != "" {
		if taste.HasFold(never.IDs("models"), model) {
			add("model", model)
		}
		if fam := facts.Family(model); fam != "" && taste.HasFold(never.IDs("families"), fam) {
			add("model family", fam)
		}
	}
	loraNames := make([]string, 0, len(settings.LoRAs))
	for _, l := range settings.LoRAs {
		loraNames = append(loraNames, l.Name)
		if taste.HasFold(never.IDs("loras"), l.Name) {
			add("LoRA", l.Name)
		}
	}
	for _, role := range facts.Roles(loraNames) {
		if role != "" && taste.HasFold(never.IDs("roles"), role) {
			add("LoRA role", role)
		}
	}
	size := cmp.Or(settings.Size, card.DefaultSize)
	if w, h, ok := parseSize(size); ok {
		if shape := taste.Orientation(float64(w), float64(h)); shape != "" && taste.HasFold(never.IDs("shapes"), shape) {
			add("shape", shape)
		}
		if res := taste.Resolution(float64(w), float64(h)); res != "" && taste.HasFold(never.IDs("resolutions"), res) {
			add("resolution", cmp.Or(taste.ResolutionName(res), res))
		}
	}
	if model != "" {
		for _, trait := range facts.ResultTraits(model, loraNames) {
			if taste.HasFold(never.IDs("traits"), trait) {
				add("trait", trait)
			}
		}
	}
	if len(problems) > 0 {
		return plugin.Ruled{Rule: "taste", Err: invalid("the user's taste never uses " + strings.Join(problems, ", ") + "; choose another option")}
	}
	return nil
}

func parseSize(size string) (int, int, bool) {
	ws, hs, ok := strings.Cut(strings.ToLower(strings.TrimSpace(size)), "x")
	if !ok {
		return 0, 0, false
	}
	w, errW := strconv.Atoi(ws)
	h, errH := strconv.Atoi(hs)
	return w, h, errW == nil && errH == nil && w > 0 && h > 0
}

// quoted is each distinct word once, quoted, in the order they came.
func quoted(words []string) []string {
	var out []string
	for _, word := range words {
		if q := strconv.Quote(word); !slices.Contains(out, q) {
			out = append(out, q)
		}
	}
	return out
}

// guideKept is how long an MCP conversation is taken to still hold a guide it was sent.
const guideKept = 30 * time.Minute

// guidesSent is when each conversation's generate or models replies last carried each prompting guide.
var guidesSent = struct {
	sync.Mutex
	at map[string]time.Time
}{at: map[string]time.Time{}}

func (s services) guideSentKey(ctx context.Context, a store.Account, guides []string) string {
	return fmt.Sprintf("%p/%d/%s/%s", s.Store, a.ID, queue.From(ctx).Ref, strings.Join(guides, "\x00"))
}

// guidesOf are the prompting guides of a model among entries, or of a cloud model they leave out.
func (s services) guidesOf(ctx context.Context, a store.Account, entries []modelEntry, model string) ([]string, error) {
	kin := radiance.Kin(nil, model)
	if i := slices.IndexFunc(entries, func(e modelEntry) bool { return e.ID == model }); i >= 0 {
		kin = entries[i].kin
	}
	return library.GuideTexts(ctx, s.Store, a, kin)
}

type guidedKey struct{}

// WithGuides names the prompting guides whoever writes the prompts queued under ctx was given, each
// as library.GuideTexts gives a model's, in place of any named before.
func WithGuides(ctx context.Context, guides ...[]string) context.Context {
	known := map[string]bool{}
	for _, texts := range guides {
		if len(texts) > 0 {
			known[strings.Join(texts, "\x00")] = true
		}
	}
	return context.WithValue(ctx, guidedKey{}, known)
}

// guided reports whether the writer of a call's prompts was given a model's guides: Chat's say so
// (WithGuides), and an MCP conversation's came with an earlier call's reply (newGuides, models).
func (s services) guided(ctx context.Context, a store.Account, guides []string) bool {
	if known, ok := ctx.Value(guidedKey{}).(map[string]bool); ok {
		return known[strings.Join(guides, "\x00")]
	}
	guidesSent.Lock()
	defer guidesSent.Unlock()
	at, sent := guidesSent.at[s.guideSentKey(ctx, a, guides)]
	return sent && time.Since(at) <= guideKept
}

// adapting is the Enhance level of each model a call's prompts are adapted for as they run: those with
// a prompting guide the prompts weren't written to. A prompt has one form, so where the writer knows
// the guides of several of the models, and they differ, it is adapted for each. A call that chooses its
// own enhance, or leaves guides out of its add-ons, keeps to that.
func (s services) adapting(ctx context.Context, a store.Account, args generateArgs, entries []modelEntry, models []string) (map[string]string, error) {
	out := map[string]string{}
	if args.Enhance != "" || args.Kind == "audio" || !a.Access.Features["promptAssistant"] ||
		args.EnhanceAddOns != nil && !slices.Contains(*args.EnhanceAddOns, store.AddOnGuides) {
		return out, nil
	}
	guides, known := map[string]string{}, map[string]bool{}
	for _, model := range models {
		texts, err := s.guidesOf(ctx, a, entries, model)
		if err != nil {
			return nil, err
		}
		if len(texts) == 0 {
			continue
		}
		guides[model] = strings.Join(texts, "\x00")
		if s.guided(ctx, a, texts) {
			known[guides[model]] = true
		}
	}
	for model, guide := range guides {
		if len(known) != 1 || !known[guide] {
			out[model] = store.EnhanceGuides
		}
	}
	return out, nil
}

// newGuides are the prompting guides of the models an MCP conversation hasn't had in the last
// half hour, by model, so a guide comes with its model's first use and again once a client has
// likely summarised it away.
func (s services) newGuides(ctx context.Context, a store.Account, entries []modelEntry, kind string, models []string) (map[string]string, error) {
	if entries == nil && slices.ContainsFunc(models, func(m string) bool { return s.Queue.ProviderOf(kind, m) != store.ProviderCloud }) {
		var err error
		if entries, err = s.catalogue(ctx, a, kind); err != nil {
			return nil, err
		}
	}
	out := map[string]string{}
	for _, model := range models {
		guides, err := s.guidesOf(ctx, a, entries, model)
		if err != nil {
			return nil, err
		}
		if len(guides) == 0 {
			continue
		}
		key := s.guideSentKey(ctx, a, guides)
		guidesSent.Lock()
		for k, at := range guidesSent.at {
			if time.Since(at) > guideKept {
				delete(guidesSent.at, k)
			}
		}
		_, sent := guidesSent.at[key]
		guidesSent.at[key] = cmp.Or(guidesSent.at[key], time.Now())
		guidesSent.Unlock()
		if !sent {
			out[model] = strings.Join(guides, "\n")
		}
	}
	return out, nil
}

// countWord is a number an instruction asks for, in digits or words.
const countWord = `(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a dozen|a few|some)`

// promptInstructions match a request to Studio sent as a prompt, such as "make five images of
// this scene: …"; a finished prompt such as "Create two cats on a sofa" matches none.
var promptInstructions = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\b(?:generate|make|create)\s+(?:me\s+)?` + countWord + `\s+(?:[\w-]+\s+){0,3}?(?:images?|pictures?|photos?|versions?|variations?)\b`),
	regexp.MustCompile(`(?i)\b` + countWord + `\s+(?:[\w-]+\s+){0,3}?variations\s*(?:[:;,]|please\b|of\s+(?:this|the same)\s+scene\b|$)`),
	regexp.MustCompile(`(?i)\bvariations\s+(?:please\b|of\s+(?:this|the same)\s+scene\b)`),
}

// jsonList matches a list of prompts sent as one string.
var jsonList = regexp.MustCompile(`^\s*\[\s*"`)

// promptProblem is why an MCP caller's prompts wouldn't run as meant, or "": what a prompt says runs
// as written, whatever form a model's guide gives it, so Studio refuses these and never mends them.
func promptProblem(given []string) string {
	for _, prompt := range given {
		if jsonList.MatchString(prompt) {
			return "a prompt reads as a list in one string; pass prompts as an array of strings"
		}
		if found := prompts.RefersBack(prompt); found != "" {
			return fmt.Sprintf("a prompt refers to another prompt or an earlier turn (%q) and the model sees each prompt alone; spell out what it refers to in full", found)
		}
		for _, pattern := range promptInstructions {
			if found := pattern.FindString(prompt); found != "" {
				return fmt.Sprintf("a prompt holds an instruction (%q) and prompts run as written; pass the number as count and only what the picture shows as the prompt", strings.Join(strings.Fields(found), " "))
			}
		}
	}
	return ""
}

// loraModel is the chosen model when it lists every named LoRA or runs in the cloud, else the
// kind's model that lists them all, of the class when one is asked for, as firstFit prefers. The
// chosen one stays when none does, for fitLoRAs to say why.
func (s services) loraModel(ctx context.Context, a store.Account, kind, tier, chosen string, loras []string) (string, error) {
	edit := kind == "edit"
	if edit {
		kind = "image"
	}
	takes := func(model string) bool {
		listed, err := s.Radiance.LoRANames(ctx, model)
		return err == nil && !slices.ContainsFunc(loras, func(name string) bool { return !slices.Contains(listed, name) })
	}
	if s.Queue.ProviderOf(kind, chosen) == store.ProviderCloud || takes(chosen) {
		return chosen, nil
	}
	entries, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", err
	}
	withheld, err := s.Store.Withheld(ctx, "models")
	if err != nil {
		return "", err
	}
	entries = slices.DeleteFunc(entries, func(e modelEntry) bool {
		return e.ID == chosen || withheld[e.ID] || !e.Capabilities.LoRAs || edit && !e.Edits || tier != "" && e.Tier != queue.SpeedOf(tier) || !takes(e.ID)
	})
	proven, err := s.Store.Proven(ctx, kind)
	if err != nil {
		return "", err
	}
	model, _ := firstFit(entries, proven)
	return cmp.Or(model, chosen), nil
}

// recentGenerates answers a generate call repeated within two minutes in the same run, as a client
// retrying a call it thinks failed does, with the jobs the first one queued; a chat's next turn
// asking for the same again queues it again.
var recentGenerates = recentCalls{calls: map[string]recentCall{}}

type recentCall struct {
	at     time.Time
	result map[string]any
	jobs   []store.Job
}

type recentCalls struct {
	mu    sync.Mutex
	calls map[string]recentCall
}

func (r *recentCalls) get(key string) (recentCall, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, call := range r.calls {
		if time.Since(call.at) > 2*time.Minute {
			delete(r.calls, k)
		}
	}
	call, ok := r.calls[key]
	return call, ok
}

func (r *recentCalls) put(key string, call recentCall) {
	r.mu.Lock()
	defer r.mu.Unlock()
	call.at = time.Now()
	r.calls[key] = call
}

// fitLoRAs refuses, before anything queues, LoRAs the model doesn't have or that Radiance says
// don't apply to it, alone or together, naming them so the assistant can choose again from the
// loras tool.
func (s services) fitLoRAs(ctx context.Context, model string, loras []store.LoRA) error {
	if len(loras) == 0 {
		return nil
	}
	// A model Radiance can't list LoRAs for now is left to Radiance to judge once queued.
	loraIDs, err := s.Radiance.LoRANames(ctx, model)
	if err != nil {
		return nil
	}
	var missing, misfits []string
	for _, lora := range loras {
		switch {
		case !slices.Contains(loraIDs, lora.Name):
			missing = append(missing, lora.Name)
		default:
			if fits, known := s.Radiance.LoRAFits(ctx, model, lora.Name); known && !fits {
				misfits = append(misfits, lora.Name)
			}
		}
	}
	var problems []string
	if len(missing) > 0 {
		var models struct{ Data []struct{ ID string } }
		if raw, err := s.Radiance.Models(ctx); err == nil {
			_ = json.Unmarshal(raw, &models)
		}
		for _, name := range missing {
			if slices.ContainsFunc(models.Data, func(m struct{ ID string }) bool { return m.ID == name }) {
				problems = append(problems, name+" is a model, not a LoRA; name it in models")
				continue
			}
			problem := model + " has no LoRA named " + name
			if near := resembling(name, loraIDs); len(near) > 0 {
				problem += "; did you mean " + strings.Join(near, " or ") + "?"
			}
			problems = append(problems, problem)
		}
	}
	if len(misfits) > 0 {
		problems = append(problems, strings.Join(misfits, ", ")+" doesn't fit "+model)
	}
	if len(problems) == 0 && len(loras) > 1 {
		names := make([]string, len(loras))
		for i, lora := range loras {
			names[i] = lora.Name
		}
		if fits, known := s.Radiance.LoRAFits(ctx, model, names...); known && !fits {
			problems = append(problems, strings.Join(names, ", ")+" don't fit "+model+" together; use fewer")
		}
	}
	if len(problems) > 0 {
		return invalid(strings.Join(problems, "; ") + "; choose from the loras tool's list for this model, or leave LoRAs out")
	}
	return nil
}

// loras are the LoRAs a tool names, each at the strength asked, else its Library record's, else
// full, as Radiance applies it. Zero leaves one out.
func loras(known library.LoRAs, asked []LoRAArgument) ([]store.LoRA, error) {
	var out []store.LoRA
	for _, lora := range asked {
		if strings.TrimSpace(lora.Name) == "" || strings.Contains(lora.Name, ":") {
			return nil, invalid("name each LoRA as the loras tool lists it")
		}
		strength := cmp.Or(known.Of(lora.Name).Strength, 1)
		if lora.Strength != nil {
			strength = *lora.Strength
		}
		out = append(out, store.LoRA{Name: lora.Name, Strength: strength})
	}
	if err := strengthsFit(known, out); err != nil {
		return nil, err
	}
	return slices.DeleteFunc(out, func(l store.LoRA) bool { return l.Strength == 0 }), nil
}

// NamedLoRAs are the LoRAs a tool names for a model, refused where it doesn't take them; nil when it
// named no list, which leaves them as they would be.
func NamedLoRAs(ctx context.Context, s plugin.Services, model string, asked []LoRAArgument) (*[]store.LoRA, error) {
	if asked == nil {
		return nil, nil
	}
	known, err := library.LoadLoRAs(ctx, s.Store)
	if err != nil {
		return nil, err
	}
	named, err := loras(known, asked)
	if err != nil {
		return nil, err
	}
	if model != "" {
		err = services{s}.fitLoRAs(ctx, model, named)
	}
	return &named, err
}

// strengthsFit refuses, naming each, LoRA strengths outside the range their Library records give,
// else outside -2 to 2. Zero, which leaves a LoRA out, always fits.
func strengthsFit(known library.LoRAs, loras []store.LoRA) error {
	var problems []string
	for _, lora := range loras {
		low, high := known.Of(lora.Name).Range()
		if lora.Strength != 0 && (lora.Strength < low || lora.Strength > high) {
			problems = append(problems, fmt.Sprintf("from %s to %s for %s", strconv.FormatFloat(low, 'g', -1, 64), strconv.FormatFloat(high, 'g', -1, 64), lora.Name))
		}
	}
	if len(problems) > 0 {
		return plugin.Ruled{Rule: "lora strength", Err: invalid("use a strength " + strings.Join(problems, ", "))}
	}
	return nil
}

// requestSettings turns the tool's named controls, over its other settings, into one model's,
// leaving out and naming those its card says it doesn't take.
func (s services) requestSettings(ctx context.Context, args generateArgs, model string, card queue.Capabilities) (store.Settings, []string, error) {
	settings := args.Settings
	if args.NegativePrompt != "" {
		settings.Negative = args.NegativePrompt
	}
	if len(args.References) > 0 {
		settings.References = nil
	}
	if len(args.Roles) > len(args.References) {
		return settings, nil, invalid("give roles one role for each reference")
	}
	for i, id := range args.References {
		ref := store.Reference{ID: id, Muted: slices.Contains(args.Muted, id)}
		if i < len(args.Roles) {
			ref.Role = args.Roles[i]
		}
		settings.References = append(settings.References, ref)
	}
	// The queue refuses a song for a model whose card takes none.
	if args.Song != 0 {
		settings.References = append(settings.References, store.Reference{ID: args.Song, Role: "song"})
	}
	if len(args.LoRAs) > 0 {
		settings.LoRAs = nil
	}
	if len(settings.LoRAs) > 0 || len(args.LoRAs) > 0 {
		known, err := library.LoadLoRAs(ctx, s.Store)
		if err != nil {
			return settings, nil, err
		}
		if err := strengthsFit(known, settings.LoRAs); err != nil {
			return settings, nil, err
		}
		named, err := loras(known, args.LoRAs)
		if err != nil {
			return settings, nil, err
		}
		settings.LoRAs = append(settings.LoRAs, named...)
	}
	if args.Seconds < 0 {
		return settings, nil, invalid("choose a positive video length")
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
	if args.Strength != nil {
		settings.Strength = args.Strength
	}
	if args.Sampler != "" {
		settings.Sampler = args.Sampler
	}
	if args.Scheduler != "" {
		settings.Scheduler = args.Scheduler
	}
	// The cloud takes the resolution and shape as asked. The size stays beside them for the local
	// model a job may move to, without an image's scale, which many of those don't make.
	cloud := s.Queue.ProviderOf(args.Kind, model) == store.ProviderCloud
	if cloud && args.Resolution != "" {
		settings.Resolution = strings.ToLower(args.Resolution)
		if imageTier(args.Resolution) > 0 {
			args.Resolution = ""
		}
	}
	switch {
	case args.Size != "":
		w, h := radiance.Size(args.Size)
		if w <= 0 || h <= 0 {
			return settings, nil, invalid("give size as WIDTHxHEIGHT")
		}
		if err := card.CheckLeast(w, h); err != nil {
			return settings, nil, invalid(strings.TrimPrefix(err.Error(), queue.ErrInvalidJob.Error()+": "))
		}
		settings.Size, settings.Aspect = args.Size, ""
	case args.Aspect != "" || args.Resolution != "":
		size, err := sizeFor(args, card)
		if err != nil {
			return settings, nil, err
		}
		settings.Size = size
		if cloud && args.Aspect != "" {
			settings.Aspect = shapeOf(args.Aspect)
		}
	}
	// A card Studio hasn't read says nothing, so its model keeps every control.
	var dropped []string
	if card.Kind != "" {
		if settings.Negative != "" && !card.Negative {
			settings.Negative = ""
			dropped = append(dropped, "negative_prompt: "+model+" takes none")
		}
		if settings.Steps != nil && card.FixedSteps > 0 && int(*settings.Steps) != card.FixedSteps {
			settings.Steps = nil
			dropped = append(dropped, fmt.Sprintf("steps: %s always runs %d", model, card.FixedSteps))
		}
		if settings.Sampler != "" && len(card.Samplers) > 0 && !slices.Contains(card.Samplers, settings.Sampler) {
			settings.Sampler = ""
			dropped = append(dropped, "sampler: "+model+" takes "+strings.Join(card.Samplers, ", "))
		}
		// Only a video model's card lists its schedulers.
		if settings.Scheduler != "" && card.Kind == "video" && !slices.Contains(card.Schedulers, settings.Scheduler) {
			settings.Scheduler = ""
			dropped = append(dropped, "scheduler: "+model+" takes "+cmp.Or(strings.Join(card.Schedulers, ", "), "none"))
		}
	}
	return settings, dropped, nil
}

// withPictures adds characters' pictures after a request's own references, as many as the model's
// card leaves room for; a video takes them only as reference pictures, never as a frame.
func withPictures(kind string, references []store.Reference, pictures []int64, card queue.Capabilities) []store.Reference {
	most, role := 0, ""
	switch {
	case kind == "image" && card.Kind == "":
		most = queue.MaxReferences
	case kind == "image":
		most = card.References
	case kind == "video":
		most, role = card.VideoReferences, "reference"
	}
	used := 0
	for _, r := range references {
		switch {
		case kind == "image" || r.Role == "reference":
			used++
		case (r.Role == "" || r.Role == "start" || r.Role == "end") && !card.KeyframesWithRefs:
			return references
		}
	}
	out := slices.Clone(references)
	for _, id := range pictures {
		if used < most && !slices.ContainsFunc(references, func(r store.Reference) bool { return r.ID == id }) {
			out = append(out, store.Reference{ID: id, Role: role})
			used++
		}
	}
	return out
}

// aspectWords are the shapes assistants name in words.
var aspectWords = map[string]string{"portrait": "2:3", "vertical": "2:3", "tall": "2:3",
	"landscape": "3:2", "horizontal": "3:2", "wide": "3:2", "square": "1:1"}

// shapeOf is an aspect as an assistant wrote it (16:9, 16/9 or a word) as width:height.
func shapeOf(aspect string) string {
	aspect = strings.ToLower(strings.TrimSpace(aspect))
	return strings.ReplaceAll(cmp.Or(aspectWords[aspect], aspect), "/", ":")
}

// sizeFor is the requested aspect, else the shape of the model's default size, at a video's named
// resolution, else the model's canvas (Area), within its card.
func sizeFor(args generateArgs, card queue.Capabilities) (string, error) {
	width, height := radiance.Size(card.DefaultSize)
	shaped := width > 0 && height > 0
	ratio := 1.0
	switch {
	case args.Aspect != "":
		var ok bool
		if ratio, ok = queue.Ratio(shapeOf(args.Aspect)); !ok {
			return "", invalid("give the aspect as width:height, such as 16:9")
		}
	case args.Kind == "video":
		ratio = 16.0 / 9
	case shaped:
		ratio = float64(width) / float64(height)
	}
	area := card.Area()
	side := imageTier(args.Resolution)
	switch {
	case side > 0 && args.Kind == "image":
		// A card that names no limit makes its default size, else about a megapixel.
		native := max(card.MaxPixels, area)
		makes := func(side int) bool { return side*side <= native && side*side >= min(card.MinPixels, native) }
		if !makes(side) {
			offered := slices.DeleteFunc(slices.Clone(imageTiers), func(tier string) bool { return !makes(imageTier(tier)) })
			instead := "leave resolution out"
			if len(offered) > 0 {
				instead = "choose " + strings.Join(offered, " or ") + ", or " + instead
			}
			return "", invalid("this model doesn't make " + strings.ToUpper(args.Resolution) + " natively; " + instead)
		}
		area = side * side
	case slices.Contains(clipResolutions, args.Resolution):
		short, _ := strconv.Atoi(strings.TrimSuffix(args.Resolution, "p"))
		area = int(float64(short*short) * max(ratio, 1/ratio))
	case args.Resolution != "":
		return "", invalid("choose a video resolution of 480p, 720p or 1080p, or an image's of 1K, 2K or 4K")
	}
	return card.Fit(ratio, area), nil
}

// imageTier is the side of the square canvas an image resolution names: 1024 for 1K, 2048 for 2K
// and 4096 for 4K, else 0.
func imageTier(resolution string) int {
	switch strings.ToUpper(resolution) {
	case "1K", "2K", "4K":
		return 1024 * int(resolution[0]-'0')
	}
	return 0
}

// The sources a modelEntry names.
const (
	sourceLocal = "local"
	sourceCloud = "cloud"
)

type modelEntry struct {
	ID string `json:"id"`
	// Source is where the model runs: local (Radiance) or cloud.
	Source string `json:"source"`
	// Family is the family whose LoRAs and prompting guide the model shares, empty when none is known.
	Family string `json:"family,omitempty"`
	// Tier is the model's class, fast or quality (Capabilities.Speed), as generate's tier takes it.
	Tier         string             `json:"tier,omitempty"`
	Capabilities queue.Capabilities `json:"capabilities"`
	Edits        bool               `json:"editsImages,omitempty"`
	Chat         bool               `json:"chat,omitempty"`
	// Used is how many of the account's gallery items the model made, and LastUsedAt when it made
	// the newest (Unix milliseconds), which models adds.
	Used       int   `json:"used"`
	LastUsedAt int64 `json:"lastUsedAt,omitempty"`
	// Guides are Library's prompting guides for the model, which models adds when asked, written out
	// on the first model that follows them and named by that model's ID on the rest.
	Guides []string `json:"guides,omitempty"`
	// DefaultFor lists the kinds (image, edit, video, chat) the model is the account's default for,
	// and fast or quality where it is the one the account's Settings choose for that class.
	DefaultFor []string `json:"defaultFor,omitempty"`
	// Voices are the library voices a speech model offers, which generate's voice setting names
	// besides the model's own (Capabilities.BuiltInVoices).
	Voices []string `json:"voices,omitempty"`
	// kin is the model and the rest of its family, whose guides it follows without its own.
	kin []string
	// state is the model's place in Radiance's router, such as resident or failed.
	state string
	// name is the model as Studio's pickers show it.
	name string
	// rank is its finer tier within its class (queue.Tiers), which Studio's own pick orders by.
	rank string
}

// modelID is the ID of the entry people know as model, else model as given: an ID as written,
// then an ID or name that reads the same without case, spaces and punctuation, then one that
// holds it. Of several that match, such as a family's, it is the account's default, else a loaded
// one, else the first.
func modelID(entries []modelEntry, model string) string {
	if slices.ContainsFunc(entries, func(e modelEntry) bool { return e.ID == model }) {
		return model
	}
	want := squash(model)
	for _, matches := range []func(name string) bool{
		func(name string) bool { return name == want },
		func(name string) bool { return len(want) > 2 && strings.Contains(name, want) },
	} {
		var found []modelEntry
		for _, entry := range entries {
			if matches(squash(entry.ID)) || matches(squash(entry.name)) {
				found = append(found, entry)
			}
		}
		for _, prefer := range []func(modelEntry) bool{
			func(e modelEntry) bool { return len(e.DefaultFor) > 0 },
			func(e modelEntry) bool { return e.state == "resident" },
			func(modelEntry) bool { return true },
		} {
			if i := slices.IndexFunc(found, prefer); i >= 0 {
				return found[i].ID
			}
		}
	}
	return model
}

// squash is a name's letters and digits in lower case.
func squash(name string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, name)
}

// Model is the ID Radiance serves for a generation model as an assistant named it, or why not,
// naming the listed models it resembles. A class (fast or quality) is the account's model for
// it; a cloud model, and no model, pass as given.
func Model(ctx context.Context, s plugin.Services, a store.Account, kind, model string) (string, error) {
	if store.IsSpeed(model) && (kind == "image" || kind == "video") {
		return ResolveModel(ctx, s, a, kind, model)
	}
	if model == "" || s.Queue.ProviderOf(kind, model) == store.ProviderCloud {
		return model, nil
	}
	entries, err := services{s}.catalogue(ctx, a, kind)
	if err != nil {
		return "", err
	}
	id := modelID(entries, model)
	return id, services{s}.served(ctx, a, entries, kind, []string{id})
}

// served refuses local models Radiance doesn't list, naming the kind's listed ones they resemble.
// Admission lets any model through while it can't see Radiance's list, so a name an assistant
// wrote, or a default since renamed, would otherwise fail only once it ran. A model Radiance
// lists but hasn't opened yet has no kind, so it passes.
func (s services) served(ctx context.Context, a store.Account, entries []modelEntry, kind string, models []string) error {
	listed := func(entries []modelEntry, unopened bool) func(string) bool {
		return func(model string) bool {
			return s.Queue.ProviderOf(kind, model) == store.ProviderCloud || slices.ContainsFunc(entries, func(e modelEntry) bool {
				return e.ID == model && (!unopened || e.Capabilities.Kind == "unknown")
			})
		}
	}
	unknown := slices.DeleteFunc(slices.Clone(models), listed(entries, false))
	if len(unknown) == 0 {
		return nil
	}
	all, err := s.entries(ctx, a, "")
	if err != nil {
		return err
	}
	if unknown = slices.DeleteFunc(unknown, listed(all, true)); len(unknown) == 0 {
		return nil
	}
	return unknownModels(queue.ErrUnknownModel, entries, cmp.Or(kind, "generation"), unknown)
}

// unknownModels names the models the catalogue doesn't list and the listed ones they resemble, so
// a caller can retry with a real ID.
func unknownModels(err error, entries []modelEntry, kind string, models []string) error {
	var problems []string
	for _, model := range models {
		if slices.ContainsFunc(entries, func(e modelEntry) bool { return e.ID == model }) {
			continue
		}
		var near []string
		for _, e := range entries {
			if len(resembling(model, []string{e.ID, e.name})) > 0 {
				near = append(near, e.ID)
			}
		}
		near = near[:min(len(near), 5)]
		problem := fmt.Sprintf("there is no %s model %q", kind, model)
		if len(near) > 0 {
			problem += "; did you mean " + strings.Join(near, " or ") + "?"
		}
		problems = append(problems, problem)
	}
	if len(problems) == 0 {
		return err
	}
	return invalid(strings.Join(problems, "; ") + "; use an id from the models tool")
}

// resembling are up to five of candidates that contain want or that want contains, ignoring case.
func resembling(want string, candidates []string) []string {
	var near []string
	want = strings.ToLower(want)
	for _, c := range candidates {
		if lower := strings.ToLower(c); c != "" && (strings.Contains(lower, want) || strings.Contains(want, lower)) {
			near = append(near, c)
		}
	}
	return near[:min(len(near), 5)]
}

// catalogue lists the account's Radiance models of a kind, or every kind when empty, with what each
// is the default for.
func (s services) catalogue(ctx context.Context, a store.Account, kind string) ([]modelEntry, error) {
	out, err := s.entries(ctx, a, kind)
	if err != nil {
		return nil, err
	}
	chosen, err := s.defaults(ctx, a)
	if err != nil {
		return nil, err
	}
	for i, m := range out {
		out[i].DefaultFor = chosen.roles(m.Capabilities.Kind, m.ID)
	}
	return out, nil
}

// entries is catalogue without the defaults, which are chosen among them.
func (s services) entries(ctx context.Context, a store.Account, kind string) ([]modelEntry, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return nil, err
	}
	cards, err := library.Capabilities(ctx, s.Store, models)
	if err != nil {
		return nil, err
	}
	names, err := library.ModelNames(ctx, s.Store)
	if err != nil {
		return nil, err
	}
	parts := a.Access.Features["promptAssistant"]
	out := []modelEntry{}
	for _, m := range models {
		if m.Member {
			continue
		}
		card := cards[m.ID]
		if !parts {
			card = card.WithoutParts()
		}
		entry := modelEntry{ID: m.ID, Source: sourceLocal, Family: radiance.FamilyOf(models, m.ID), Capabilities: card, Edits: m.Capabilities.ImageEdit, Chat: m.Capabilities.Chat, kin: radiance.Kin(models, m.ID), state: m.State,
			name: library.ModelName(m, names[m.ID])}
		if card.Generates() {
			entry.Tier, entry.rank = card.Speed, card.Tier(0)
		}
		if kind == "" || entry.Capabilities.Kind == kind || kind == "chat" && entry.Chat {
			out = append(out, entry)
		}
	}
	return out, nil
}

// defaultModels is Settings › Models as an account has it, each uncensored model that runs in its
// standard one's place, with the Edit menu's own choice. edits is the same for edits, where an image
// model stands only if it edits.
type defaultModels struct {
	store.WorkDefaults
	edits store.WorkDefaults
	edit  string
}

// of is the model chosen for a kind: image, edit (the Edit menu's own choice, else the image
// default), video or chat. It may name a class (store.IsSpeed).
func (d defaultModels) of(kind string) string {
	switch kind {
	case "image":
		return d.ImageModel
	case "edit":
		return cmp.Or(d.edit, d.edits.ImageModel)
	case "video":
		return d.VideoModel
	case "chat":
		return d.TextModel
	}
	return ""
}

// ofSpeed is the model chosen for a class of a kind, an edit's the image one.
func (d defaultModels) ofSpeed(kind, speed string) string {
	if kind == "edit" {
		return d.edits.OfSpeed("image", speed)
	}
	return d.OfSpeed(kind, speed)
}

// roles are what a model that makes output is the default for: its kinds, through a class it is
// chosen for too, then those classes.
func (d defaultModels) roles(output, model string) (roles []string) {
	for _, kind := range []string{"image", "edit", "video", "chat"} {
		if chosen := d.of(kind); chosen == model || store.IsSpeed(chosen) && d.ofSpeed(kind, chosen) == model {
			roles = append(roles, kind)
		}
	}
	for _, speed := range queue.Speeds {
		if d.OfSpeed(output, speed) == model {
			roles = append(roles, speed)
		}
	}
	return roles
}

func (s services) defaults(ctx context.Context, a store.Account) (defaultModels, error) {
	work, _, err := s.Store.Work(ctx)
	if err != nil {
		return defaultModels{}, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return defaultModels{}, err
	}
	work = a.ShownWork(work.For(prefs))
	// Read once, and only where an uncensored model is Radiance's.
	entries := sync.OnceValue(func() []modelEntry {
		entries, err := s.entries(ctx, a, "")
		if err != nil {
			slog.Warn("Studio could not check the uncensored default models", "error", err)
		}
		return entries
	})
	out := defaultModels{WorkDefaults: work.Prefer(func(kind, model string) bool { return s.runs(ctx, a, entries, kind, model) })}
	out.edits = work.Prefer(func(kind, model string) bool {
		if kind == "image" {
			kind = "edit"
		}
		return s.runs(ctx, a, entries, kind, model)
	})
	if prefs.EditModel != nil {
		out.edit = *prefs.EditModel
	}
	return out, nil
}

// runs reports whether an uncensored default of a kind (image, edit, video or chat) can run for the
// account now, else its standard one does. A class always can, as its own models are checked apart.
func (s services) runs(ctx context.Context, a store.Account, entries func() []modelEntry, kind, model string) bool {
	output := kind
	if kind == "edit" {
		output = "image"
	}
	switch {
	case store.IsSpeed(model) && kind != "chat":
		return true
	case kind == "chat" && store.IsPreset(model):
		p, err := s.Store.Preset(ctx, a, model)
		return err == nil && slices.ContainsFunc([]string{p.Model, p.FallbackModel}, func(model string) bool {
			return model != "" && s.runs(ctx, a, entries, kind, model)
		})
	case kind == "chat" && radiance.CloudModel(model):
		return s.cloudAllowed(ctx, a, kind, model) && s.Assistant.Answers(ctx, model)
	case radiance.CloudModel(model) || s.Queue.ProviderOf(output, model) == store.ProviderCloud:
		if !s.cloudAllowed(ctx, a, output, model) {
			return false
		}
		if card, _ := s.Cloud.Generation(model); kind == "edit" && !card.Edit {
			return false
		}
		if s.Cloud.GenerationModels == nil {
			return true
		}
		// A gateway that can't list its models now may still run them.
		listed, err := s.Cloud.GenerationModels(ctx)
		return err != nil || slices.Contains(listed, model)
	}
	return slices.ContainsFunc(entries(), func(m modelEntry) bool {
		switch {
		case m.ID != model:
			return false
		case kind == "chat":
			// One that failed to load would fail again.
			return m.Chat && m.state != "failed"
		}
		return (m.Capabilities.Kind == output || m.Capabilities.Kind == "unknown") && (kind != "edit" || m.Edits)
	})
}

// pickModel chooses the account's model of a kind: image, edit (an image model that takes
// references), video or chat. A tier asks for its class (queue.SpeedOf): the model Settings ›
// Models chooses for it, else Studio's pick among the class's (pickSpeed). Without one it takes the
// kind's default from Settings › Models, an edit falling back to the image default; one that names
// a class is that class's. Each goes to its uncensored model first where the account may use one and
// it can run (defaults). With neither, it is the fastest sensible one: fast, turbo, standard,
// then quality.
// A model a job recently finished on comes before one none has (a new model may not work yet), and
// a loaded one before the rest.
// A chat default may be a preset's ID, which stands for it here too, while the account may use it.
// Without a chat default, a chat model is a cloud assistant.model, else the assistant's local pick,
// else the first. It also tells whether it switched from a default Radiance no longer serves.
func (s services) pickModel(ctx context.Context, a store.Account, kind, tier string) (string, bool, error) {
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return "", false, err
	}
	if speed := queue.SpeedOf(tier); speed != "" {
		return s.pickClass(ctx, a, kind, speed, defaults)
	}
	if chosen := defaults.of(kind); !store.IsSpeed(chosen) {
		return s.pickFrom(ctx, a, kind, chosen)
	}
	return s.classModel(ctx, a, kind, defaults.of(kind))
}

// classModel is the account's model for a class a default names, else, where the class has none,
// Studio's own pick of the kind.
func (s services) classModel(ctx context.Context, a store.Account, kind, speed string) (string, bool, error) {
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return "", false, err
	}
	if model, switched, err := s.pickClass(ctx, a, kind, speed, defaults); err == nil {
		return model, switched, nil
	}
	return s.pickFrom(ctx, a, kind, "")
}

// pickClass is the model Settings › Models chooses for a class of a kind while it can run, else
// Studio's pick among the class's, telling whether it switched from the one chosen.
func (s services) pickClass(ctx context.Context, a store.Account, kind, speed string, defaults defaultModels) (string, bool, error) {
	output := kind
	if kind == "edit" {
		output = "image"
	}
	entries, err := s.catalogue(ctx, a, output)
	if err != nil {
		return "", false, err
	}
	chosen := defaults.ofSpeed(kind, speed)
	switched := false
	if chosen != "" {
		if s.Queue.ProviderOf(output, chosen) == store.ProviderCloud {
			if s.cloudAllowed(ctx, a, output, chosen) && (kind != "edit" || s.cardOf(entries, chosen).Edit) {
				return chosen, false, nil
			}
			switched = true
		} else if s.served(ctx, a, entries, output, []string{chosen}) != nil {
			switched = true
		} else if i := slices.IndexFunc(entries, func(e modelEntry) bool { return e.ID == chosen }); kind != "edit" || i >= 0 && entries[i].Edits {
			return chosen, false, nil
		}
	}
	model, err := s.pickSpeed(ctx, entries, kind, speed)
	if err == nil && model == "" {
		err = plugin.ToolError{Message: fmt.Sprintf("No %s %s model fits; name one from models", speed, output)}
	}
	return model, switched, err
}

// pickSpeed is Studio's own pick among entries of a kind (image, edit or video) and class, as
// firstFit prefers, empty where there is none.
func (s services) pickSpeed(ctx context.Context, entries []modelEntry, kind, speed string) (string, error) {
	output, edit := kind, kind == "edit"
	if edit {
		output = "image"
	}
	withheld, err := s.Store.Withheld(ctx, "models")
	if err != nil {
		return "", err
	}
	ranks := []string{"fast", "turbo"}
	if speed == store.SpeedQuality {
		ranks = []string{"quality", "standard"}
	}
	proven, err := s.Store.Proven(ctx, output)
	if err != nil {
		return "", err
	}
	model, _ := firstFit(ranked(entries, ranks, func(m modelEntry) bool {
		return m.Capabilities.Kind == output && !withheld[m.ID] && (!edit || m.Edits)
	}), proven)
	return model, nil
}

// ranked are the entries that fit, in the order of their finer tiers.
func ranked(entries []modelEntry, ranks []string, fits func(modelEntry) bool) (out []modelEntry) {
	for _, rank := range ranks {
		for _, m := range entries {
			if m.rank == rank && fits(m) {
				out = append(out, m)
			}
		}
	}
	return out
}

// cloudAllowed reports whether the account may run a cloud model of a kind here.
func (s services) cloudAllowed(ctx context.Context, a store.Account, kind, model string) bool {
	allowed := a.Access.Features["cloudModels"] && s.Cloud != nil &&
		(kind == "chat" && s.Cloud.Converse != nil || kind != "chat" && s.Cloud.Generation != nil)
	if allowed && kind == "chat" && !a.Access.Features["uncensoredModels"] {
		if restricted, err := s.Store.RestrictedModel(ctx, model); err != nil || restricted {
			return false
		}
	}
	return allowed
}

// presetRuns reports whether the account may write as a preset with its model, or its fallback, there.
func (s services) presetRuns(ctx context.Context, a store.Account, id string) bool {
	p, err := s.Store.Preset(ctx, a, id)
	if err != nil {
		return false
	}
	return slices.ContainsFunc([]string{p.Model, p.FallbackModel}, func(model string) bool {
		if model == "" || radiance.CloudModel(model) {
			return model != "" && s.cloudAllowed(ctx, a, "chat", model)
		}
		models, err := s.catalogue(ctx, a, "chat")
		return err == nil && s.served(ctx, a, models, "chat", []string{model}) == nil
	})
}

// pickFrom is pickModel without a class and with the kind's default given: a model, or none.
func (s services) pickFrom(ctx context.Context, a store.Account, kind, chosen string) (string, bool, error) {
	edit := kind == "edit"
	if edit {
		kind = "image"
	}
	if kind == "chat" && store.IsPreset(chosen) {
		if s.presetRuns(ctx, a, chosen) {
			return chosen, false, nil
		}
		chosen = ""
	}
	switchedCloud := false
	if chosen != "" && (radiance.CloudModel(chosen) || s.Queue.ProviderOf(kind, chosen) == store.ProviderCloud) {
		if s.cloudAllowed(ctx, a, kind, chosen) {
			return chosen, false, nil
		}
		chosen, switchedCloud = "", kind != "chat"
	}
	models, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", false, err
	}
	// A default Radiance no longer serves, such as a renamed model, gives way to the nearest it
	// does, as a failed job's switch would (queue.Nearest).
	if chosen != "" && s.served(ctx, a, models, kind, []string{chosen}) == nil {
		return chosen, false, nil
	}
	// Studio's own pick never lands on a model turned off or that no administrator has reviewed.
	withheld, err := s.Store.Withheld(ctx, "models")
	if err != nil {
		return "", false, err
	}
	models = slices.DeleteFunc(models, func(m modelEntry) bool { return withheld[m.ID] || edit && !m.Edits })
	if chosen != "" && kind != "chat" {
		for _, id := range s.Queue.Nearest(ctx, kind, chosen) {
			if slices.ContainsFunc(models, func(m modelEntry) bool { return m.ID == id }) {
				return id, true, nil
			}
		}
	}
	if kind == "chat" {
		// A model that failed to load would fail again.
		models = slices.DeleteFunc(models, func(m modelEntry) bool { return m.state == "failed" })
		// Then studio.yaml's assistant.model while the cloud answers it, else as the assistant picks
		// a local model (radiance.Assistant.Local), else any other.
		assistant := cmp.Or(s.Assistant, &radiance.Assistant{})
		ctx = radiance.WithAccount(ctx, a)
		set, usual := assistant.Default(ctx)
		if radiance.CloudModel(usual) && !assistant.CloudOut(ctx) && a.Access.Features["cloudModels"] &&
			s.Cloud != nil && s.Cloud.Converse != nil {
			blocked := false
			if !a.Access.Features["uncensoredModels"] {
				if restricted, err := s.Store.RestrictedModel(ctx, usual); err != nil || restricted {
					blocked = true
				}
			}
			if !blocked {
				return set, false, nil
			}
		}
		listed := make([]radiance.Model, len(models))
		for i, m := range models {
			listed[i].ID, listed[i].State, listed[i].Capabilities.Chat = m.ID, m.state, true
		}
		if model, ok := assistant.Local(ctx, listed, "", true); ok {
			return assistant.Named(ctx, model), false, nil
		}
		if len(models) > 0 {
			return models[0].ID, false, nil
		}
	}
	fits := ranked(models, []string{"fast", "turbo", "standard", "quality"}, func(modelEntry) bool { return true })
	proven, err := s.Store.Proven(ctx, kind)
	if err != nil {
		return "", false, err
	}
	if model, ok := firstFit(fits, proven); ok {
		return model, switchedCloud, nil
	}
	return "", false, plugin.ToolError{Message: fmt.Sprintf("No %s model fits; name one from models", kind)}
}

// firstFit is the first of models, in order, that a job recently finished on (proven), a loaded one
// first, else the first loaded one, else the first.
func firstFit(models []modelEntry, proven map[string]bool) (string, bool) {
	for _, ok := range []func(m modelEntry) bool{
		func(m modelEntry) bool { return proven[m.ID] && m.state == "resident" },
		func(m modelEntry) bool { return proven[m.ID] },
		func(m modelEntry) bool { return m.state == "resident" },
		func(modelEntry) bool { return true },
	} {
		if i := slices.IndexFunc(models, ok); i >= 0 {
			return models[i].ID, true
		}
	}
	return "", false
}

func (s services) models(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Kind   string `json:"kind"`
		Guides bool   `json:"guides"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	models, err := s.catalogue(ctx, a, args.Kind)
	if err != nil {
		return nil, err
	}
	cloud, err := s.cloudModels(ctx, a, args.Kind)
	if err != nil {
		return nil, err
	}
	// A model turned off or that no administrator has reviewed isn't offered to choose from.
	withheld, err := s.Store.Withheld(ctx, "models")
	if err != nil {
		return nil, err
	}
	// Nor is one generate would refuse for the account's Taste.
	never, facts, err := s.never(ctx, a)
	if err != nil {
		return nil, err
	}
	models = slices.DeleteFunc(append(models, cloud...), func(m modelEntry) bool {
		return withheld[m.ID] || m.Capabilities.Kind != "chat" && neverModel(never, facts, m.ID)
	})
	uses, err := s.Store.ModelUses(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	first := map[string]string{}
	for i, m := range models {
		models[i].Used, models[i].LastUsedAt = uses[m.ID].Count, uses[m.ID].LastAt
		if args.Guides {
			guides, err := library.GuideTexts(ctx, s.Store, a, m.kin)
			if err != nil {
				return nil, err
			}
			// An MCP conversation that read a guide writes to it, so generate needn't adapt its prompts.
			if len(guides) > 0 && queue.From(ctx).Kind == "mcp" {
				guidesSent.Lock()
				guidesSent.at[s.guideSentKey(ctx, a, guides)] = time.Now()
				guidesSent.Unlock()
			}
			key := strings.Join(guides, "\x00")
			if id, seen := first[key]; seen && key != "" {
				guides = []string{"Same as " + id}
			} else {
				first[key] = m.ID
			}
			models[i].Guides = guides
		}
		if m.Capabilities.VoiceLibrary {
			if voices, err := s.Radiance.Voices(ctx, m.ID); err == nil {
				models[i].Voices = voices
			} else {
				slog.Warn("List audio voices", "model", m.ID, "error", err)
			}
		}
	}
	return models, nil
}

// cloudModels are the cloud generation models of kind, or every kind when empty, that the account
// may use.
func (s services) cloudModels(ctx context.Context, a store.Account, kind string) ([]modelEntry, error) {
	if !a.Access.Features["cloudModels"] || s.Cloud == nil || s.Cloud.GenerationModels == nil {
		return nil, nil
	}
	ids, err := s.Cloud.GenerationModels(ctx)
	if err != nil {
		slog.Warn("List cloud generation models", "error", err)
		return nil, nil
	}
	chosen, err := s.defaults(ctx, a)
	if err != nil {
		return nil, err
	}
	var restricted *store.Restricted
	if !a.Access.Features["uncensoredModels"] {
		var err error
		if restricted, err = s.Store.RestrictedModels(ctx); err != nil {
			return nil, err
		}
	}
	out := []modelEntry{}
	for _, id := range ids {
		card, _ := s.Cloud.Generation(id)
		if kind != "" && card.Kind != kind {
			continue
		}
		if restricted.Has(id) {
			continue
		}
		entry := modelEntry{ID: id, Source: sourceCloud, Family: radiance.CloudFamilyOf(id), Tier: card.Speed, Capabilities: card, Edits: card.Edit, kin: radiance.Kin(nil, id), name: radiance.CloudModelName(id)}
		entry.DefaultFor = chosen.roles(card.Kind, id)
		out = append(out, entry)
	}
	return out, nil
}

type queuedJob struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Model  string `json:"model"`
	Status string `json:"status"`
	Prompt string `json:"prompt,omitempty"`
	// Fallback says why a job asked of the cloud runs on a local model instead.
	Fallback string `json:"fallback,omitempty"`
}

// queued reports jobs a tool queued: how long until the last is ready, counting the account's
// work ahead of them, and where their results show, which for an MCP client is a page that needs
// no sign-in and reloads until they finish.
func (s services) queued(ctx context.Context, a store.Account, jobs []store.Job) (map[string]any, error) {
	out := make([]queuedJob, 0, len(jobs))
	gallery := "/images"
	ours := map[int64]bool{}
	for _, job := range jobs {
		ours[job.ID] = true
		switch job.Kind {
		case "video":
			gallery = "/videos"
		case "audio":
			gallery = "/audio"
		}
		out = append(out, queuedJob{ID: job.ID, Kind: job.Kind, Model: job.Model, Status: job.Status, Prompt: job.Prompt, Fallback: job.Fallback})
	}
	result := map[string]any{"jobs": out}
	ahead, err := s.Store.Ahead(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	// Waiting work runs in order, so what follows the last of these doesn't hold them up.
	last := -1
	for i, job := range ahead {
		if ours[job.ID] {
			last = i
		}
	}
	ahead = slices.DeleteFunc(ahead[:last+1], func(j store.Job) bool { return ours[j.ID] })
	result["ahead"] = len(ahead)
	// The wait counts the work ahead whose time is known; the estimate needs each of these jobs'.
	wait, _, err := s.Store.ExpectedTotal(ctx, a.ID, ahead)
	if err != nil {
		return nil, err
	}
	own, known, err := s.Store.ExpectedTotal(ctx, a.ID, jobs)
	if err != nil {
		return nil, err
	}
	if known {
		result["readySeconds"] = math.Round(wait + own)
	}
	state, err := s.Store.QueueState(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	stopped := s.Queue.Paused()
	if state.Paused || state.Held || slices.ContainsFunc(jobs, func(j store.Job) bool {
		return slices.Contains(state.HeldGroups, j.GroupID) || slices.ContainsFunc(stopped, func(p queue.PausedModel) bool { return p.Model == j.Model })
	}) {
		result["paused"] = "Work is paused, so these wait until it resumes."
	}
	where := "gallery"
	if queue.From(ctx).Kind == "mcp" && s.Shares != nil && s.Shares.Run != nil {
		// Each group has its own page, named by its set's title where there are several.
		links := map[string]string{}
		for _, job := range jobs {
			if _, done := links[job.SetTitle]; !done {
				if links[job.SetTitle], err = s.Shares.Run(ctx, a.ID, cmp.Or(job.GroupID, job.ID)); err != nil {
					return nil, err
				}
			}
		}
		where = "link"
		if len(links) > 1 {
			where = "links"
			result[where] = links
		} else {
			result[where] = links[jobs[0].SetTitle]
		}
	} else {
		result[where] = gallery
	}
	if queue.From(ctx).Kind == "chat" {
		result["note"] = "Queued, not made yet. Tell the user what you queued, never that it is made. Don't poll; read a job with queue only when asked. Queue nothing further the user didn't ask for: no extra batch, copies or variations of your own."
	} else {
		result["note"] = "Queued, not made yet. Tell the user what you queued, never that it is made, and give them " + where + ", where the results show as they finish. Don't poll; read a job with queue only when asked. Queue nothing further the user didn't ask for: no extra batch, copies or variations of your own."
	}
	// The assistant hears when cloud work already went to a local model.
	if slices.ContainsFunc(jobs, queue.HitCloudLimit) {
		result["cloud"] = "Jobs with a fallback switched to a local model for the reason it gives. Tell the user this in plain words, without model IDs."
	}
	return result, nil
}

func (s services) reuse(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		IDs       []int64       `json:"ids"`
		Mode      string        `json:"mode"`
		Prompt    *string       `json:"prompt"`
		Model     string        `json:"model"`
		Recipe    string        `json:"recipe"`
		Closest   bool          `json:"recipe_closest"`
		OnlyLoRAs bool          `json:"recipe_loras_only"`
		Kind      string        `json:"kind"`
		Count     int           `json:"count"`
		Settings  reuseSettings `json:"settings"`
		Enhance   string        `json:"enhance"`
		AddOns    *[]string     `json:"enhance_add_ons"`
		Set       int64         `json:"set"`
		Only      string        `json:"only"`
		Add       string        `json:"add"`
		Swap      *struct{ From, To string }
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var err error
	if args.Model, err = Model(ctx, s.Services, a, args.Kind, args.Model); err != nil {
		return nil, err
	}
	if args.Set != 0 {
		if len(args.IDs) > 0 || args.Only != "" && args.Only != "disliked" {
			return nil, invalid("give ids or a set, and only disliked or nothing")
		}
		filter := store.GalleryFilter{Set: args.Set}
		if args.Only == "disliked" {
			filter.Verdict = "hide"
		}
		items, err := s.Store.Gallery(ctx, a.ID, filter, nil, queue.MaxReuse+1)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 || len(items) > queue.MaxReuse {
			return nil, invalid(fmt.Sprintf("that set has %d such items; reuse runs 1 to %d, so name ids instead", len(items), queue.MaxReuse))
		}
		for _, item := range items {
			args.IDs = append(args.IDs, item.ID)
		}
		args.Count = cmp.Or(args.Count, 1)
	}
	if !store.ValidSelection(args.IDs) || len(args.IDs) > queue.MaxReuse {
		return nil, invalid(fmt.Sprintf("give 1 to %d distinct gallery item IDs", queue.MaxReuse))
	}
	parts := []string{args.Add}
	if args.Swap != nil {
		parts = append(parts, args.Swap.To)
	}
	if err := s.wanted(ctx, a, false, parts...); err != nil {
		return nil, err
	}
	if args.Prompt != nil {
		if err := s.wanted(ctx, a, true, *args.Prompt); err != nil {
			return nil, err
		}
	}
	named, err := NamedLoRAs(ctx, s.Services, args.Model, args.Settings.LoRAs)
	if err != nil {
		return nil, err
	}
	if named != nil {
		args.Settings.Settings.LoRAs = *named
	}
	whole := false
	if args.Recipe != "" {
		recipe, err := library.RecipeNamed(ctx, s.Services, a, args.Recipe, args.Closest, args.OnlyLoRAs)
		if err != nil {
			return nil, err
		}
		whole = recipe.Model != ""
		if !whole && named == nil {
			named = &recipe.Settings.LoRAs
			args.Settings.Settings.LoRAs = *named
			if args.Model != "" {
				if err := s.fitLoRAs(ctx, args.Model, *named); err != nil {
					return nil, err
				}
			}
		}
		if whole {
			if args.Model != "" || args.Kind != "" {
				return nil, invalid("a recipe names its own model and kind; leave them out")
			}
			args.Kind, args.Model = recipe.Kind, recipe.Model
			if args.Settings.Settings, err = overRecipe(recipe.Settings, args.Settings.Settings, false); err != nil {
				return nil, err
			}
		}
	}
	if err := s.wantedReuse(ctx, a, args.IDs, args.Kind, args.Model, args.Settings.Settings); err != nil {
		return nil, err
	}
	r := queue.Reuse{Recipe: whole, LoRAs: named, Prompt: args.Prompt, Model: args.Model, Kind: args.Kind, Count: args.Count, Settings: args.Settings.Settings, Enhance: args.Enhance, EnhanceAddOns: args.AddOns}
	if args.Swap != nil {
		if args.Swap.From == "" {
			return nil, invalid("give swap a from")
		}
		from, found := regexp.MustCompile("(?i)"+regexp.QuoteMeta(args.Swap.From)), false
		for _, id := range args.IDs {
			item, err := s.Store.Media(ctx, a.ID, id)
			if err != nil {
				return nil, err
			}
			if args.Prompt != nil {
				item.Prompt = *args.Prompt
			}
			found = found || from.MatchString(item.Prompt)
		}
		if !found {
			return nil, invalid("no prompt has " + strconv.Quote(args.Swap.From))
		}
		r.Change = func(prompt string) string { return from.ReplaceAllLiteralString(prompt, args.Swap.To) }
	}
	if add := strings.TrimSpace(args.Add); add != "" {
		swap := r.Change
		r.Change = func(prompt string) string {
			if swap != nil {
				prompt = swap(prompt)
			}
			return strings.TrimRight(prompt, " ,.;\n") + ", " + add
		}
	}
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
		ID       int64    `json:"id"`
		Scale    int      `json:"scale"`
		Strength *float64 `json:"strength"`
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
	engine, ok := options.Engine(source.Kind == "video", cmp.Or(args.Scale, 2))
	if !ok {
		return nil, invalid("no upscaler is available for this item")
	}
	job := store.JobInput{Settings: store.Settings{Strength: options.StrengthOn(engine, args.Strength)}, Scale: args.Scale}.Job("upscale", "")
	job.Model, job.ParentID = engine.ID, &args.ID
	job, err = s.Queue.Admit(ctx, a, job)
	if err != nil {
		return nil, err
	}
	return s.queued(ctx, a, []store.Job{job})
}

func (s services) characters(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action      string `json:"action"`
		Name        string `json:"name"`
		NewName     string `json:"new_name"`
		Appearance  string `json:"appearance"`
		Face        *int64 `json:"face"`
		Body        *int64 `json:"body"`
		Scene       *int64 `json:"scene"`
		Angle       *int64 `json:"angle"`
		Expressions *int64 `json:"expressions"`
		Turnaround  *int64 `json:"turnaround"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "", "list":
		return s.Store.Characters(ctx, a.ID)
	case "cards":
		return prompts.Cards, nil
	case "save":
	default:
		return nil, plugin.Choose([]string{"list", "save", "cards"})
	}
	character, err := s.character(ctx, a, args.Name)
	if err != nil && !errors.Is(err, plugin.ErrToolArguments) {
		return nil, err
	}
	character.Name = strings.TrimSpace(cmp.Or(args.NewName, args.Name))
	if args.NewName != "" && character.ID == 0 {
		return nil, invalid("no character is named " + args.Name + "; characters lists them")
	}
	if appearance := strings.TrimSpace(args.Appearance); appearance != "" {
		character.Appearance = appearance
	}
	for _, picture := range []struct{ from, to *int64 }{{args.Face, &character.Face}, {args.Body, &character.Body}, {args.Scene, &character.Scene},
		{args.Angle, &character.Angle}, {args.Expressions, &character.Expressions}, {args.Turnaround, &character.Turnaround}} {
		if picture.from != nil {
			*picture.to = *picture.from
		}
	}
	if character.Name == "" || utf8.RuneCountInString(character.Name) > 80 || character.Appearance == "" || len(character.Appearance) > 2000 {
		return nil, invalid("give a name and an appearance within 2,000 characters")
	}
	saved, err := s.Store.SaveCharacter(ctx, a.ID, character)
	if errors.Is(err, store.ErrCharacterName) || errors.Is(err, store.ErrCharacterPicture) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return nil, err
	}
	store.CharacterSaved.Publish(s.Publish, a.ID, saved)
	return saved, nil
}

// character is the account's character of a name.
func (s services) character(ctx context.Context, a store.Account, name string) (store.Character, error) {
	c, err := s.Store.CharacterNamed(ctx, a.ID, name)
	if errors.Is(err, sql.ErrNoRows) {
		err = invalid("no character is named " + name + "; characters lists them")
	}
	return c, err
}

func (s services) deleteCharacter(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Name string `json:"name"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	character, err := s.character(ctx, a, args.Name)
	if err != nil {
		return nil, err
	}
	if err := s.Store.DeleteCharacter(ctx, a.ID, character.ID); err != nil {
		return nil, err
	}
	store.CharacterDeleted.Publish(s.Publish, a.ID, store.RemovedID{ID: character.ID})
	return map[string]any{"deleted": character.Name}, nil
}
