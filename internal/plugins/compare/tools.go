package compare

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/tools"
)

// The actions of Compare's tools.
var readActions = []string{"list", "get"}
var runActions = []string{"run", "again", "add", "continue", "retry", "rename", "winner", "archive", "restore"}

func (s *service) tools() map[string]plugin.Tool {
	provider := ""
	if s.Enabled("cloud") {
		provider = `"provider":{"enum":["radiance","cloud"],"description":"Where it runs; radiance when omitted."},` + "\n"
	}
	variant := `{"type":"object","additionalProperties":false,"properties":{
"label":{"type":"string","description":"A short name for the variant."},
"kind":{"enum":["image","video"],"description":"What the variant makes."},
` + provider + `"model":{"type":"string","description":"The model ID."},
"settings":{"type":"object","description":"The variant's settings by Studio's names, such as steps, guidance, negative, seed, size, seconds, count, sampler, scheduler, loras as [{name, strength}] and its own prompt."}}}`
	id := `"id":{"type":"integer","description":"The comparison."}`
	returnsLink := ""
	if s.Enabled("shares") {
		returnsLink = " Returns a link to the results."
	}
	return map[string]plugin.Tool{
		"comparisons": {Title: "Comparisons", Call: s.toolCall(readActions...), InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(readActions...)+`,"description":"list comparisons, or read one with its lettered variants."},
`+id+`,
"query":{"type":"string","description":"list: words from titles and prompts."},
"cursor":{"type":"string","description":"list: the nextCursor of the previous page."}`, `"action"`),
			Description: "List the user's comparisons or read one with its variants, lettered A, B, C."},
		"variants": {Title: "Offer Variants", Mutates: true, Call: s.toolCall(runActions...), InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(runActions...)+`,"description":"run a new comparison; or, on one: run it again, add variants, continue a scouted matrix with the models the user chose, retry a failed variant, rename it, pick its winner, archive or restore it."},
"title":{"type":"string","description":"run and rename: the title."},
"prompt":{"type":"string","description":"run: the shared finished prompt."},
"source":{"type":"integer","description":"run: the gallery item this comparison starts from, whose prompt, kind, model and settings fill in what the variants leave out."},
"vary":{"type":"object","additionalProperties":false,"description":"run: one base run that changes along one axis.","properties":{
"axis":{"enum":["seed","prompt","size","model","strength"],"description":"What changes."},
"base":`+variant+`,
"values":{"type":"array","minItems":2,"description":"The seeds, prompts, sizes, model IDs or strengths to try."},
"lora":{"type":"string","description":"strength: the LoRA to vary."}},"required":["axis","base","values"]},
"variants":{"type":"array","minItems":1,"items":`+variant+`,"description":"run: two or more variants spelt out, instead of vary; add: the variants to add."},
"matrix":{"type":"object","additionalProperties":false,"description":"run: every prompt on every model.","properties":{
"base":`+variant+`,
"prompts":{"type":"array","items":{"type":"string"},"minItems":1,"description":"The prompts, a row each."},
"models":{"type":"array","items":{"type":"string"},"minItems":1,"description":"The model IDs, a column each."},
"count":{"type":"integer","minimum":1,"description":"Images of each prompt on each model."},
"scout":{"type":"boolean","description":"Make two images on each model, then hold the rest until the user chooses which models continue. Use it for large runs."}},"required":["prompts","models"]},
"models":{"type":"array","items":{"type":"string"},"description":"continue: the models that make the rest; what waits for the others is dropped, and with none all of it is. Never choose for the user."},
"media":{"type":"array","items":{"type":"integer"},"minItems":1,"description":"run: compare these gallery items as they are: two or more images alone, or beside the variants made, such as the source with other LoRAs or models on its seed."},
"choices":{"type":"array","items":{"type":"string"},"minItems":1,"description":"again: only these variants, by letter; retry: the one variant."},
"winner":{"type":"integer","description":"winner: the gallery item that wins, which is liked in place of any earlier pick; omit to clear the pick."},
`+id+``, `"action"`),
			Description: "Run or manage side-by-side comparisons (lettered A, B, C) varying one axis, prompts against models, explicit variants, or existing gallery images." + returnsLink},
	}
}

func (s *service) toolCall(actions ...string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
		return s.compareAction(ctx, a, raw, actions)
	}
}

// promptsOf are the prompts a call gives, before any it takes from the item it starts from.
func promptsOf(prompt string, variants []variantInput, vary *variation, across *matrix) []string {
	prompts := []string{prompt}
	for _, v := range variants {
		prompts = append(prompts, v.Settings.Prompt)
	}
	if vary != nil {
		prompts = append(prompts, vary.Base.Settings.Prompt)
		if vary.Axis == "prompt" {
			for _, raw := range vary.Values {
				prompts = append(prompts, string(raw))
			}
		}
	}
	if across != nil {
		prompts = append(append(prompts, across.Base.Settings.Prompt), across.Prompts...)
	}
	return prompts
}

func (s *service) compareAction(ctx context.Context, a accounts.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		Action   string         `json:"action"`
		Title    string         `json:"title"`
		Prompt   string         `json:"prompt"`
		Source   *int64         `json:"source"`
		Vary     *variation     `json:"vary"`
		Variants []variantInput `json:"variants"`
		ID       int64          `json:"id"`
		Query    string         `json:"query"`
		Cursor   string         `json:"cursor"`
		Media    []int64        `json:"media"`
		Choices  []string       `json:"choices"`
		Winner   *int64         `json:"winner"`
		Matrix   *matrix        `json:"matrix"`
		Models   []string       `json:"models"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.Choose(actions)
	}
	if err := tools.WantedWords(ctx, s.Services, a, promptsOf(args.Prompt, args.Variants, args.Vary, args.Matrix)...); err != nil {
		return nil, err
	}
	comparison := named{args.ID}
	switch args.Action {
	case "run":
		input := runInput{Title: args.Title, Prompt: args.Prompt, SourceID: args.Source, Variants: args.Variants, Vary: args.Vary, Matrix: args.Matrix, MediaIDs: args.Media}
		if len(args.Media) > 0 && len(args.Variants) == 0 && args.Vary == nil {
			out, err := s.fromMedia(ctx, a, input)
			if errors.Is(err, errInput) {
				return nil, plugin.ToolError{Message: "Give 2 or more distinct gallery images without a source, or variants or vary to make beside them"}
			}
			return out, err
		}
		if args.Source != nil {
			item, err := s.Store.Items.Media(ctx, a.ID, *args.Source)
			if err != nil {
				return nil, err
			}
			args.Prompt = cmp.Or(strings.TrimSpace(args.Prompt), item.Prompt)
			if args.Vary != nil {
				inherit(&args.Vary.Base, item, s.Queue.ProviderOf)
			}
			if args.Matrix != nil {
				inherit(&args.Matrix.Base, item, s.Queue.ProviderOf)
				if len(args.Matrix.Prompts) == 0 && args.Prompt != "" {
					args.Matrix.Prompts = []string{args.Prompt}
				}
			}
			for i := range args.Variants {
				inherit(&args.Variants[i], item, s.Queue.ProviderOf)
			}
		}
		if err := s.namedModels(ctx, a, args.Variants, args.Vary); err != nil {
			return nil, err
		}
		if args.Matrix != nil {
			var err error
			if args.Matrix.Models, err = s.matrixModels(ctx, a, cmp.Or(args.Matrix.Base.Kind, "image"), args.Matrix.Models); err != nil {
				return nil, err
			}
		}
		out, err := s.create(ctx, a, runInput{Title: args.Title, Prompt: args.Prompt, SourceID: args.Source, Variants: args.Variants, Vary: args.Vary, Matrix: args.Matrix, MediaIDs: args.Media}, nil)
		if errors.Is(err, errInput) || errors.Is(err, errConflict) {
			return nil, plugin.ToolError{Message: "Give a prompt and 2 or more variants of image or video models, one axis to vary, or a matrix of prompts and models"}
		}
		if err != nil {
			return nil, err
		}
		return s.withShareLink(ctx, a, out)
	case "list":
		return s.list(ctx, a.ID, args.Query, args.Cursor)
	case "get":
		return s.detail(ctx, a, comparison)
	case "again":
		if len(args.Choices) == 0 {
			out, err := s.again(ctx, a, comparison)
			if err != nil {
				return nil, err
			}
			return s.withShareLink(ctx, a, out)
		}
		input, err := s.template(ctx, a.ID, args.ID)
		if err != nil {
			return nil, err
		}
		var chosen []variantInput
		for i, variant := range input.Variants {
			want := variantLetter(i)
			if slices.ContainsFunc(args.Choices, func(c string) bool { return strings.EqualFold(strings.TrimSpace(c), want) }) {
				chosen = append(chosen, variant)
			}
		}
		if len(chosen) < 2 {
			return nil, plugin.ToolError{Message: "Choose two or more of the comparison's letters"}
		}
		input.Variants = chosen
		out, err := s.create(ctx, a, input, &args.ID)
		if err != nil {
			return nil, err
		}
		return s.withShareLink(ctx, a, out)
	case "add":
		if len(args.Variants) == 0 {
			return nil, plugin.ToolError{Message: "Give the variants to add"}
		}
		if err := s.namedModels(ctx, a, args.Variants, nil); err != nil {
			return nil, err
		}
		return s.variants(ctx, a, variantsForm{comparison, args.Variants})
	case "continue":
		read, err := s.one(ctx, a.ID, args.ID)
		if err != nil {
			return nil, err
		}
		if len(args.Models) > 0 && len(read.Variants) > 0 {
			if args.Models, err = s.matrixModels(ctx, a, read.Variants[0].Kind, args.Models); err != nil {
				return nil, err
			}
		}
		return s.resume(ctx, a, resumeForm{comparison, args.Models})
	case "retry":
		if len(args.Choices) != 1 {
			return nil, plugin.ToolError{Message: "Choose the one variant to retry, by letter"}
		}
		pos, ok := parseVariantLetter(args.Choices[0])
		if !ok {
			return nil, plugin.ToolError{Message: "Choose the one variant to retry, by letter"}
		}
		return s.retryVariant(ctx, a, variantPosition{comparison, strconv.Itoa(pos)})
	case "rename":
		return s.edit(ctx, a, titleForm{comparison, args.Title})
	case "winner":
		return s.pick(ctx, a, pickForm{comparison, args.Winner})
	case "archive":
		return s.archive(ctx, a, comparison)
	case "restore":
		return s.restore(ctx, a, comparison)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}

// withShareLink gives an MCP client the public page that shows the variants as they finish.
func (s *service) withShareLink(ctx context.Context, a accounts.Account, out submission) (any, error) {
	if len(out.JobIDs) == 0 || jobrequest.From(ctx).Kind != "mcp" || !s.On("shares") {
		return out, nil
	}
	job, err := s.Store.Jobs.Job(ctx, a.ID, out.JobIDs[0])
	if err != nil {
		return nil, err
	}
	link, err := s.Shares().Run(ctx, a.ID, cmp.Or(job.GroupID, job.ID))
	return struct {
		submission
		Link string `json:"link"`
	}{out, link}, err
}

// namedModels refuses a model the assistant named unless Radiance serves it, and puts each
// variant's model by its ID.
func (s *service) namedModels(ctx context.Context, a accounts.Account, variants []variantInput, vary *variation) error {
	for i := range variants {
		var err error
		if variants[i].Model, err = tools.Model(ctx, s.Services, a, variants[i].Kind, variants[i].Model); err != nil {
			return err
		}
	}
	if vary == nil {
		return nil
	}
	if vary.Axis != "model" || vary.Base.Model != "" {
		var err error
		if vary.Base.Model, err = tools.Model(ctx, s.Services, a, vary.Base.Kind, vary.Base.Model); err != nil {
			return err
		}
	}
	if vary.Axis == "model" {
		for i, raw := range vary.Values {
			var model string
			if json.Unmarshal(raw, &model) != nil || strings.TrimSpace(model) == "" {
				continue
			}
			resolved, err := tools.Model(ctx, s.Services, a, vary.Base.Kind, model)
			if err != nil {
				return err
			}
			vary.Values[i], _ = json.Marshal(resolved)
		}
	}
	return nil
}

// matrixModels are the models the assistant named, by ID, each once.
func (s *service) matrixModels(ctx context.Context, a accounts.Account, kind string, models []string) ([]string, error) {
	var out []string
	for _, name := range models {
		id, err := tools.Model(ctx, s.Services, a, kind, name)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out, nil
}

// inherit fills in what a variant leaves out from the item its comparison starts from: the item's
// kind and model, and on that model its settings under the variant's own, one result each.
func inherit(variant *variantInput, item items.Media, provider func(kind, model string) provenance.Provider) {
	if variant.Model == "" {
		variant.Kind, variant.Model, variant.Provider = item.Kind, item.Model, provider(item.Kind, item.Model)
	}
	if variant.Kind != item.Kind || variant.Model != item.Model {
		return
	}
	merged := jobs.JobInput{Settings: item.Settings}
	merged.Served, merged.Sent, merged.SentNegative, merged.Count = "", "", "", nil
	merged.LoRAs, merged.References = slices.Clone(item.Settings.LoRAs), slices.Clone(item.Settings.References)
	// The variant holds only the settings it set, so decoding them over the item's replaces those.
	if own, err := json.Marshal(variant.Settings); err == nil && json.Unmarshal(own, &merged) == nil {
		variant.Settings = merged
	}
}
