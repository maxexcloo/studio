package plugin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

const maxToolJobs = 50

var tiers = []string{"turbo", "fast", "standard", "quality"}

type loraArgument struct {
	Name     string   `json:"name"`
	Strength *float64 `json:"strength,omitempty"`
}

type generateArgs struct {
	Prompt         string                     `json:"prompt,omitempty"`
	Prompts        []string                   `json:"prompts,omitempty"`
	Kind           string                     `json:"kind,omitempty"`
	Models         []string                   `json:"models,omitempty"`
	Tier           string                     `json:"tier,omitempty"`
	Count          int                        `json:"count,omitempty"`
	NegativePrompt string                     `json:"negative_prompt,omitempty"`
	References     []int64                    `json:"references,omitempty"`
	People         []string                   `json:"people,omitempty"`
	LoRAs          []loraArgument             `json:"loras,omitempty"`
	Aspect         string                     `json:"aspect,omitempty"`
	Resolution     string                     `json:"resolution,omitempty"`
	Size           string                     `json:"size,omitempty"`
	Seconds        float64                    `json:"seconds,omitempty"`
	Seed           *int64                     `json:"seed,omitempty"`
	Steps          int                        `json:"steps,omitempty"`
	Guidance       *float64                   `json:"guidance,omitempty"`
	Sampler        string                     `json:"sampler,omitempty"`
	Scheduler      string                     `json:"scheduler,omitempty"`
	Settings       map[string]json.RawMessage `json:"settings,omitempty"`
}

const generateSchema = `"prompt":{"type":"string","description":"A finished prompt."},
"prompts":{"type":"array","items":{"type":"string"},"maxItems":50,"description":"Several finished prompts, each its own run."},
"kind":{"enum":["image","video"],"description":"Defaults to image."},
"models":{"type":"array","items":{"type":"string"},"maxItems":10,"description":"Model IDs from models; each runs every prompt. Omit to pick by tier."},
"tier":{"enum":["turbo","fast","standard","quality"],"description":"Pick a model by speed when no model is named."},
"count":{"type":"integer","minimum":1,"maximum":8,"description":"Results per prompt and model."},
"negative_prompt":{"type":"string"},
"references":{"type":"array","items":{"type":"integer"},"maxItems":4,"description":"Gallery image IDs to edit from or follow."},
"people":{"type":"array","items":{"type":"string"},"maxItems":2,"description":"Saved people to include, as if mentioned with @Name."},
"loras":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string"},"strength":{"type":"number"}},"required":["name"]}},
"aspect":{"type":"string","description":"Width to height, such as 16:9."},
"resolution":{"enum":["1K","2K","4K","480p","720p","1080p"]},
"size":{"type":"string","description":"Exact WIDTHxHEIGHT; overrides aspect and resolution."},
"seconds":{"type":"number","description":"Video length."},
"seed":{"type":"integer","minimum":-1},
"steps":{"type":"integer","minimum":1,"maximum":200},
"guidance":{"type":"number"},
"sampler":{"type":"string"},
"scheduler":{"type":"string"},
"settings":{"type":"object","description":"Other Radiance request fields."}`

func (s Services) generationTools() map[string]Tool {
	return map[string]Tool{
		"generate": {Title: "Generate", Generates: true, Mutates: true, InputSchema: schemaFor(generateSchema, ""), Call: s.generate,
			Description: "Queue images or videos from finished prompts on one or more models, with references, saved people, LoRAs and a speed tier. Returns the queued jobs; results arrive in the background."},
		"job_status": {Title: "Job Status", InputSchema: schemaFor(`"id":{"type":"integer"}`, `"id"`), Call: s.jobStatus,
			Description: "Read one job's progress and, once done, its result links. Only when the user asks: never poll."},
		"reuse": {Title: "Reuse Result", Generates: true, Mutates: true, Call: s.reuse, InputSchema: schemaFor(`
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":16},
"mode":{"enum":["again","same_seed","reference"],"description":"again: new seed; same_seed: keep the seed; reference: use the item as a reference image."},
"prompt":{"type":"string","description":"A revised finished prompt."},
"model":{"type":"string","description":"Recreate on another model."},
"kind":{"enum":["image","video"]},
"count":{"type":"integer","minimum":1,"maximum":8},
"settings":{"type":"object"}`, `"ids"`),
			Description: "Run gallery items again: with a new seed, the same seed, a revised prompt, on another model, or as a reference image."},
		"models": {Title: "Models", Call: s.models, InputSchema: schemaFor(`"kind":{"enum":["image","video","chat"]}`, ""),
			Description: "List the Radiance models this account may use, with what each accepts and its speed tier."},
	}
}

func (s Services) generate(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args generateArgs
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	prompts := args.Prompts
	if args.Prompt != "" {
		prompts = append([]string{args.Prompt}, prompts...)
	}
	if len(prompts) == 0 || len(prompts) > maxToolJobs {
		return nil, invalid("give one to 50 prompts")
	}
	if args.Kind == "" {
		args.Kind = "image"
	}
	if args.Kind != "image" && args.Kind != "video" || args.Count < 0 || args.Count > 8 || len(args.Models) > 10 {
		return nil, invalid("choose image or video, up to ten models and a count up to eight")
	}
	if args.Tier != "" && len(args.Models) > 0 || args.Tier != "" && !slices.Contains(tiers, args.Tier) {
		return nil, invalid("give models or a tier, not both")
	}
	models := args.Models
	if len(models) == 0 {
		model, err := s.pickModel(ctx, a, args.Kind, args.Tier)
		if err != nil {
			return nil, err
		}
		models = []string{model}
	}
	count := max(1, args.Count)
	jobs := []store.Job{}
	for _, model := range models {
		settings, err := s.requestSettings(ctx, args, model)
		if err != nil {
			return nil, err
		}
		kind := queue.ReusedKind(args.Kind, model)
		repeat := 1
		if kind == "image" {
			if count > 1 {
				settings["n"], _ = json.Marshal(count)
			}
		} else {
			repeat = count
		}
		for _, prompt := range prompts {
			if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 {
				return nil, invalid("each prompt must be non-empty text under 16 KiB")
			}
			for _, name := range args.People {
				if name = strings.TrimSpace(name); name != "" && !strings.Contains(strings.ToLower(prompt), "@"+strings.ToLower(name)) {
					prompt = "@" + name + " " + prompt
				}
			}
			params := map[string]json.RawMessage{}
			for key, value := range settings {
				params[key] = value
			}
			params["prompt"], _ = json.Marshal(prompt)
			request, err := json.Marshal(params)
			if err != nil {
				return nil, err
			}
			for range repeat {
				jobs = append(jobs, store.Job{Kind: kind, Model: model, Request: request})
			}
		}
	}
	if len(jobs) > maxToolJobs {
		return nil, invalid(fmt.Sprintf("that is %d jobs; keep prompts × models × video count to 50", len(jobs)))
	}
	if err := s.Queue.AdmitBatch(ctx, a, jobs, nil); err != nil {
		return nil, err
	}
	return queuedJobs(jobs), nil
}

// requestSettings turns the tool's named controls into a Radiance request for one model.
func (s Services) requestSettings(ctx context.Context, args generateArgs, model string) (map[string]json.RawMessage, error) {
	settings := map[string]json.RawMessage{}
	for key, value := range args.Settings {
		settings[key] = value
	}
	set := func(key string, value any) { settings[key], _ = json.Marshal(value) }
	if args.NegativePrompt != "" {
		set("negative_prompt", args.NegativePrompt)
	}
	if len(args.References) > 0 {
		set("referenceIds", args.References)
	}
	if len(args.LoRAs) > 0 {
		loras := []string{}
		for _, lora := range args.LoRAs {
			if strings.TrimSpace(lora.Name) == "" || strings.Contains(lora.Name, ":") {
				return nil, invalid("name each LoRA as the models tool lists it")
			}
			if lora.Strength == nil {
				loras = append(loras, lora.Name)
			} else if *lora.Strength != 0 {
				loras = append(loras, lora.Name+":"+strconv.FormatFloat(*lora.Strength, 'g', -1, 64))
			}
		}
		set("loras", loras)
	}
	if args.Seconds < 0 || args.Seconds > 60 {
		return nil, invalid("choose a video length up to 60 seconds")
	}
	if args.Seconds > 0 {
		set("seconds", strconv.FormatFloat(args.Seconds, 'f', -1, 64))
	}
	if args.Seed != nil {
		set("seed", *args.Seed)
	}
	if args.Steps > 0 {
		set("num_inference_steps", args.Steps)
	}
	if args.Guidance != nil {
		set("guidance_scale", *args.Guidance)
	}
	if args.Sampler != "" {
		set("sampler", args.Sampler)
	}
	if args.Scheduler != "" {
		set("scheduler", args.Scheduler)
	}
	switch {
	case args.Size != "":
		if w, h := radiance.Size(args.Size); w <= 0 || h <= 0 {
			return nil, invalid("give size as WIDTHxHEIGHT")
		}
		set("size", args.Size)
	case args.Aspect != "" || args.Resolution != "":
		size, err := s.sizeFor(ctx, args, model)
		if err != nil {
			return nil, err
		}
		set("size", size)
	}
	return settings, nil
}

// sizeFor scales the model's default canvas, or the named resolution, to the requested aspect.
func (s Services) sizeFor(ctx context.Context, args generateArgs, model string) (string, error) {
	ratio := 1.0
	if args.Kind == "video" {
		ratio = 16.0 / 9
	}
	if args.Aspect != "" {
		w, h, ok := strings.Cut(args.Aspect, ":")
		x, errX := strconv.ParseFloat(w, 64)
		y, errY := strconv.ParseFloat(h, 64)
		if !ok || errX != nil || errY != nil || x <= 0 || y <= 0 || x/y > 4 || y/x > 4 {
			return "", invalid("give the aspect as width:height, such as 16:9")
		}
		ratio = x / y
	}
	var area float64
	switch args.Resolution {
	case "1K":
		area = 1024 * 1024
	case "2K":
		area = 2048 * 2048
	case "4K":
		area = 4096 * 4096
	case "480p", "720p", "1080p":
		short, _ := strconv.ParseFloat(strings.TrimSuffix(args.Resolution, "p"), 64)
		area = short * short * max(ratio, 1/ratio)
	case "":
		area = 1024 * 1024
		if w, h := radiance.Size(s.defaultSize(ctx, model)); w > 0 && h > 0 {
			area = float64(w * h)
		}
	default:
		return "", invalid("choose a resolution of 1K, 2K, 4K, 480p, 720p or 1080p")
	}
	round := func(v float64) int { return max(16, int(math.Round(v/16))*16) }
	return fmt.Sprintf("%dx%d", round(math.Sqrt(area*ratio)), round(math.Sqrt(area/ratio))), nil
}

type libraryModel struct {
	size  string
	steps int
}

// libraryModels reads Library's model defaults (size and steps) when Library is enabled.
func (s Services) libraryModels(ctx context.Context, kind string) (map[string]libraryModel, error) {
	out := map[string]libraryModel{}
	if s.Enabled == nil || !s.Enabled("library") {
		return out, nil
	}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,coalesce(data->>'$.defaults.size',''),coalesce(data->>'$.defaults.num_inference_steps',0)
			FROM library_items WHERE owner_id=0 AND kind='models' AND (?='' OR data->>'$.kind'=?)`, kind, kind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, size string
			var steps int
			if err := rows.Scan(&id, &size, &steps); err != nil {
				return err
			}
			out[id] = libraryModel{size, steps}
		}
		return rows.Err()
	})
	return out, err
}

func (s Services) defaultSize(ctx context.Context, model string) string {
	models, err := s.libraryModels(ctx, "")
	if err != nil {
		return ""
	}
	return models[model].size
}

// tierOf reads a model's speed from its default steps, as legacy did: up to 4 is turbo, up to
// 16 fast and more quality; a model without default steps is standard.
func tierOf(steps int) string {
	switch {
	case steps <= 0:
		return "standard"
	case steps <= 4:
		return "turbo"
	case steps <= 16:
		return "fast"
	}
	return "quality"
}

type modelEntry struct {
	ID           string             `json:"id"`
	Tier         string             `json:"tier,omitempty"`
	Capabilities queue.Capabilities `json:"capabilities"`
	Edits        bool               `json:"editsImages,omitempty"`
	Chat         bool               `json:"chat,omitempty"`
}

func (s Services) catalogue(ctx context.Context, a store.Account, kind string) ([]modelEntry, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return nil, err
	}
	library, err := s.libraryModels(ctx, "")
	if err != nil {
		return nil, err
	}
	out := []modelEntry{}
	for _, m := range models {
		entry := modelEntry{ID: m.ID, Capabilities: queue.ModelCapabilities(m), Edits: m.Capabilities.ImageEdit, Chat: m.Capabilities.Chat}
		if entry.Capabilities.Kind != "" {
			entry.Tier = tierOf(library[m.ID].steps)
		}
		if kind == "" || entry.Capabilities.Kind == kind || kind == "chat" && entry.Chat {
			out = append(out, entry)
		}
	}
	return out, nil
}

// pickModel chooses a model of a kind in the tier, or the fastest sensible one: fast, turbo,
// standard, then quality. An empty standard tier falls back to quality and turbo to fast.
func (s Services) pickModel(ctx context.Context, a store.Account, kind, tier string) (string, error) {
	models, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", err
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
	return "", invalid("no " + kind + " model fits; name one from the models tool")
}

func (s Services) models(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ Kind string }
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	return s.catalogue(ctx, a, args.Kind)
}

type queuedJob struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Model  string `json:"model"`
	Status string `json:"status"`
	Prompt string `json:"prompt,omitempty"`
}

func queuedJobs(jobs []store.Job) map[string]any {
	out := make([]queuedJob, 0, len(jobs))
	for _, job := range jobs {
		out = append(out, queuedJob{job.ID, job.Kind, job.Model, job.Status, job.Prompt})
	}
	return map[string]any{"jobs": out, "note": "Queued: results arrive in the user's Studio gallery. Don't poll; read job_status only when asked."}
}

func (s Services) jobStatus(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ ID int64 }
	if err := Arguments(raw, &args); err != nil || args.ID <= 0 {
		return nil, invalid("give a job id")
	}
	job, err := s.Store.Job(ctx, a.ID, args.ID)
	if err != nil {
		return nil, err
	}
	results := []any{}
	for _, mediaID := range job.ResultIDs {
		m, err := s.Store.Media(ctx, a.ID, mediaID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if m.DeletedAt == nil {
			results = append(results, mediaResult(m))
		}
	}
	return map[string]any{"job": job, "results": results}, nil
}

func (s Services) reuse(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		IDs      []int64                    `json:"ids"`
		Mode     string                     `json:"mode"`
		Prompt   *string                    `json:"prompt"`
		Model    string                     `json:"model"`
		Kind     string                     `json:"kind"`
		Count    int                        `json:"count"`
		Settings map[string]json.RawMessage `json:"settings"`
	}
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	r := queue.Reuse{Prompt: args.Prompt, Model: args.Model, Kind: args.Kind, Count: args.Count, Settings: args.Settings}
	switch args.Mode {
	case "", "again":
	case "same_seed":
		r.SameSeed = true
	case "reference":
		r.Reference = true
	default:
		return nil, invalid("choose again, same_seed or reference")
	}
	jobs, err := s.Queue.Recreate(ctx, a, args.IDs, r)
	if err != nil {
		return nil, err
	}
	return queuedJobs(jobs), nil
}
