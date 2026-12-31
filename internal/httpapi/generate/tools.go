package generate

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// enhanceSchema is the enhance argument of the tools that queue prompts, each saying what leaving it out does.
const enhanceSchema = `"enhance":{"type":"string","description":"%s; guides only adapts the prompt's form to each model's prompting guide, keeping its scene; or ` + tools.ImproveStyles + `."},
"enhance_add_ons":{"type":"array","items":{"type":"string"},"description":"Enhance add-ons (run alone when enhance is off): guides (default), negative, or an improve add-on style ID from library."}`

// asideSchema is the set_aside argument of the tools that take a finished prompt.
const asideSchema = `"set_aside":{"type":"array","items":{"type":"string"},"maxItems":20,"description":"Words the user's taste always includes that this request goes against, each exactly as their taste gives it, so the prompts may leave them out. Never words can't be set aside."}`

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
var generateSchema = `"kind":{` + plugin.Enum(provenance.Kinds...) + `,"description":"Output kind; defaults to image."},
"models":{"type":"array","items":{"type":"string"},"maxItems":10,"description":"Model IDs or names from models (each runs every prompt, at its stock resolution unless sized). Omit for account default, tier, or LoRA-matched model."},
` + recipeSchema + `,
"tier":{` + plugin.Enum(capability.Speeds...) + `,"description":"Run the user's Fast or Quality model without naming one: for images fast is Draft (about 1K) and quality is Quality (the model's stock resolution). Omit for the account default, else Draft; ignored when models is set."},
"count":{"type":"integer","minimum":1,"maximum":500,"description":"Results per prompt and model (at most 500 per call); omit for the account default."},
"title":{"type":"string","description":"Short Title Case subject name grouping these results; reuse to add to a group."},
"notes":{"type":"string","maxLength":2000,"description":"One or two sentences on what this group explores, shown in the gallery."},
"titles":{"type":"array","items":{"type":"string"},"maxItems":100,"description":"Per-prompt result titles, in the order of prompts; the results stay in the call's group, which title names."},
"negative_prompt":{"type":"string","description":"What to keep out of the result."},
` + asideSchema + `,
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery IDs to edit from or reference; for audio, clips whose voice it clones, up to the model's audioReferences."},
"transcripts":{"type":"array","items":{"type":"string"},"maxItems":4,"description":"Audio only: what each reference says, word for word, in the order of references; omit or leave empty for one Studio made, which has its own words."},
"voices":{"type":"array","items":{"type":"string"},"maxItems":4,"description":"Audio only: saved voice names from voices, whose voice it clones, on a model with audioReferences; they come before any references."},
"characters":{"type":"array","items":{"type":"string"},"maxItems":4,"description":"Saved character names from characters (prepends each appearance and attaches their pictures where the model takes references)."},
"roles":{"type":"array","items":{"enum":["start","end","reference","video","audio"]},"description":"Video reference roles in order; omit for a start frame."},
"muted":{"type":"array","items":{"type":"integer"},"description":"Video reference IDs to send without audio."},
"mask":{"enum":["subject","background"],"description":"Edit only the first reference's subject or background (where supported)."},
"upscale":{"enum":[2,4],"description":"Upscale each image when finished."},
"upscale_strength":{"type":"number","minimum":0,"maximum":1,"description":"With upscale: lower blends the original back in, softening over-sharpened detail, on an upscaler that takes it; omit for the account's own, else 1."},
"speed":{` + plugin.Enum(jobs.Speeds...) + `,"description":"Scheduling priority: full-speed (exclusive), side-by-side (background beside local text), or automatic."},
"song":{"type":"integer","description":"Gallery audio or video ID used as soundtrack (where supported)."},
"loras":{"type":"array","maxItems":8,"description":"LoRAs from loras, only when asked.","items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string","description":"LoRA name from loras."},"strength":{"type":"number","minimum":-2,"maximum":2,"description":"Override strength (0 omits it; omit for LoRA default)."}},"required":["name"]}},
"aspect":{"type":"string","description":"Aspect ratio such as 16:9."},
"resolution":{` + plugin.Enum(generation.Resolutions()...) + `,"description":"Native video scale or higher image resolution (where supported)."},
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

type services struct{ plugin.Services }

// Tools are generate's tools, built on the services plugins get.
func Tools(on plugin.Services) map[string]plugin.Tool {
	s := services{on}
	ids := `"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":50,"description":"Gallery item IDs."}`
	modelsDesc := "List available Radiance models"
	source := ""
	if s.On("cloud") {
		modelsDesc, source = "List available Radiance and cloud models", "source (local or cloud), "
	}
	modelsDesc += " with capabilities, " + source + "family (models of one share LoRAs and a prompting guide), tier (fast or quality), account defaults, and used and lastUsedAt: how many of the account's gallery items each made and when it last did, so finding unused models needs no search. Models the user's taste never uses are left out, as generate refuses them. generate adapts prompts to each model's prompting guide by itself, so ask for guides only to read them."
	return map[string]plugin.Tool{
		"generate": {Title: "Generate", Mutates: true, InputSchema: plugin.Schema(fmt.Sprintf(enhanceSchema, "Omit to adapt the prompt for each model whose prompting guide you haven't been given; off runs it word for word, as to compare models on one prompt, less section labels a model doesn't read")+","+generateSchema, ""), Call: s.generate,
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
		"voices": {Title: "Voices", Mutates: true, Call: s.voices, InputSchema: plugin.Schema(`
"action":{"enum":["list","save"],"description":"list (default) the saved voices and Studio's own starters, or save by name (omitted fields keep their values)."},
"name":{"type":"string","maxLength":80,"description":"save: the voice's name; a starter's name alone adds that starter."},
"new_name":{"type":"string","maxLength":80,"description":"save: rename the voice to this."},
"id":{"type":"integer","description":"save: gallery ID of the audio to clone."},
"transcript":{"type":"string","maxLength":2000,"description":"save: what the audio says, word for word; omit for speech Studio made, which has its own words."}`, ""),
			Description: "List or save voices to clone again: pass their names to generate's voices argument, with a model that has audioReferences."},
		"delete_voice": {Title: "Delete Voice", Mutates: true, Destructive: true, MCPOnly: true, Call: s.deleteVoice,
			InputSchema: plugin.Schema(`"name":{"type":"string","description":"The voice."}`, `"name"`),
			Description: "Delete a saved voice; its clip stays in the gallery. Only when the user asks."},
		"reuse": {Title: "Reuse Result", Mutates: true, Call: s.reuse, InputSchema: plugin.Schema(ids+`,
"set":{"type":"integer","description":"Instead of ids: a result set's ID, to run each of its items again, one result each."},
"only":{"enum":["disliked"],"description":"set: only its disliked items."},
"add":{"type":"string","description":"Text to add to the end of each item's prompt."},
"swap":{"type":"object","additionalProperties":false,"description":"Replace from with to in each item's prompt.","properties":{"from":{"type":"string"},"to":{"type":"string"}},"required":["from","to"]},
"mode":{"enum":["again","same_seed","reference"],"description":"again: new seed; same_seed: keep the seed; reference: use the item as a reference image."},
"prompt":{"type":"string","description":"A revised finished prompt."},
`+asideSchema+`,
"model":{"type":"string","description":"Recreate on another model."},
`+recipeSchema+`,
"kind":{`+plugin.Enum(provenance.Kinds...)+`,"description":"What the other model makes."},
"count":{"type":"integer","minimum":1,"maximum":`+strconv.Itoa(settings.MaxImageCount)+`,"description":"Results per item for this request; omit to keep each item's own."},
"settings":{"type":"object","description":"Settings to change, by Studio's names: steps, guidance, negative, seed, size, seconds, count, sampler, scheduler, quality, background, loras as [{name, strength}] in place of the item's own, so list those to keep, or [] for none."}`+","+fmt.Sprintf(enhanceSchema, "Omit to keep the prompt as written, adapted only where another model it moves to has its own prompting guide; off runs it word for word, less section labels that model doesn't read"), ""),
			Description: "Run gallery items, or a whole result set, again: with a new seed, the same seed, a revised or adjusted prompt, other LoRAs, on another model, or as a reference image. An edit or animated clip keeps its source picture, so one whose source is deleted is skipped. To try a LoRA, keep the seed."},
		"upscale": {Title: "Upscale", Mutates: true, Call: s.upscale, InputSchema: plugin.Schema(`"id":{"type":"integer","description":"Gallery image or video ID."},
"scale":{"enum":[2,4],"description":"How many times larger; omit for 2. The upscaler's card limits what it reaches."},
"strength":{"type":"number","minimum":0,"maximum":1,"description":"Lower blends the original back in, softening over-sharpened detail, on an upscaler that takes it; omit for the account's own, else 1."}`, `"id"`),
			Description: "Queue an upscale of a gallery image or video with the account's default upscaler. Returns the queued job; the larger result arrives in the background."},
		"models": {Title: "Models", Call: s.models, InputSchema: plugin.Schema(`"kind":{`+plugin.Enum(append(slices.Clone(provenance.Kinds), "chat")...)+`,"description":"Only models of this kind."},
"guides":{"type":"boolean","description":"Also return each model's full prompting guide, which is long (default false). Only to read or explain a guide."}`, ""),
			Description: modelsDesc},
	}
}

func (s services) generate(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args generation.Request
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	made, err := s.generation().Generate(ctx, a, args, raw)
	if err != nil {
		return nil, tools.AsRefusal(err)
	}
	out := map[string]any{}
	switch {
	case made.Queued != nil:
		out = queued(ctx, made.Queued)
	case args.DryRun && made.Plan != nil:
		out["dryRun"], out["plan"] = true, made.Plan
	}
	if len(made.Dropped) > 0 {
		out["dropped"] = made.Dropped
	}
	if len(made.Rejected) > 0 {
		out["rejected"] = made.Rejected
	}
	if len(made.Guides) > 0 {
		out["guides"] = made.Guides
	}
	return out, nil
}

func (s services) models(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Kind   string `json:"kind"`
		Guides bool   `json:"guides"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	models, err := s.generation().ListModels(ctx, a, args.Kind, args.Guides)
	if err != nil {
		return nil, tools.AsRefusal(err)
	}
	return models, nil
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

// queued tells an assistant of jobs just queued: how long until the last is ready and where their
// results show, which for an MCP client is a page that needs no sign-in.
func queued(ctx context.Context, report *generation.Report) map[string]any {
	jobs, gallery := make([]queuedJob, 0, len(report.Jobs)), "/images"
	for _, job := range report.Jobs {
		switch job.Kind {
		case "video":
			gallery = "/videos"
		case "audio":
			gallery = "/videos?output=audio"
		}
		jobs = append(jobs, queuedJob{ID: job.ID, Kind: job.Kind, Model: job.Model, Status: job.Status, Prompt: job.Prompt, Fallback: job.Fallback})
	}
	result := map[string]any{"jobs": jobs, "ahead": report.Ahead}
	if report.ReadySeconds != nil {
		result["readySeconds"] = *report.ReadySeconds
	}
	if report.Paused {
		result["paused"] = "Work is paused, so these wait until it resumes."
	}
	where := "gallery"
	switch {
	case report.Links == nil:
		result[where] = gallery
	case len(report.Links) > 1:
		where = "links"
		result[where] = report.Links
	default:
		where = "link"
		result[where] = report.Links[report.Jobs[0].SetTitle]
	}
	give := ""
	if jobrequest.From(ctx).Kind != "chat" {
		give = ", and give them " + where + ", where the results show as they finish"
	}
	result["note"] = tools.SayNotMade(give)
	// The assistant hears when cloud work already went to a local model.
	if slices.ContainsFunc(report.Jobs, queue.HitCloudLimit) {
		result["cloud"] = "Jobs with a fallback switched to a local model for the reason it gives. Tell the user this in plain words, without model IDs."
	}
	return result
}

func (s services) reuse(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args generation.ReuseRequest
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	report, skipped, err := s.generation().Reuse(ctx, a, args)
	if err != nil {
		return nil, tools.AsRefusal(err)
	}
	out := queued(ctx, report)
	if len(skipped) > 0 {
		out["skipped"] = skipped
	}
	return out, nil
}

func (s services) upscale(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args generation.UpscaleRequest
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	report, err := s.generation().Upscale(ctx, a, args)
	if err != nil {
		return nil, tools.AsRefusal(err)
	}
	return queued(ctx, report), nil
}

func (s services) generation() generation.Service { return generation.Service{Services: s.Services} }
