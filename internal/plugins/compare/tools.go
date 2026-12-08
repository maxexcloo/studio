package compare

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) tools() map[string]plugin.Tool {
	variant := `{"type":"object","additionalProperties":false,"properties":{
"label":{"type":"string","description":"A short name for the variant."},
"kind":{"enum":["image","video","cloud.image","cloud.video"],"description":"The job kind."},
"model":{"type":"string","description":"The model ID."},
"settings":{"type":"object","description":"Radiance request fields for this variant."}},"required":["kind","model"]}`
	id := `"id":{"type":"integer","description":"The comparison."}`
	return map[string]plugin.Tool{
		"comparisons": {Title: "Comparisons", Call: s.toolCall("list", "get"), InputSchema: plugin.Schema(`
"action":{"enum":["list","get"],"description":"list comparisons, or read one with its lettered variants."},
`+id+`,
"query":{"type":"string","description":"list: words from titles and prompts."}`, `"action"`),
			Description: "List the user's comparisons or read one with its variants, lettered A, B, C."},
		"variants": {Title: "Offer Variants", Generates: true, Mutates: true, Call: s.toolCall("run", "pick", "rate", "again"), InputSchema: plugin.Schema(`
"action":{"enum":["run","pick","rate","again"],"description":"run a new comparison, pick its winner, rate it, or run it again."},
"title":{"type":"string","description":"run: a title."},
"prompt":{"type":"string","description":"run: the shared finished prompt."},
"source":{"type":"integer","description":"run: the gallery item this comparison starts from."},
"vary":{"type":"object","additionalProperties":false,"description":"run: one base run that changes along one axis.","properties":{
"axis":{"enum":["seed","prompt","size","model","strength"],"description":"What changes."},
"base":`+variant+`,
"values":{"type":"array","minItems":2,"maxItems":26,"description":"The seeds, prompts, sizes, model IDs or strengths to try."},
"lora":{"type":"string","description":"strength: the LoRA to vary."}},"required":["axis","base","values"]},
"variants":{"type":"array","minItems":2,"maxItems":26,"items":`+variant+`,"description":"run: each variant spelt out, instead of vary."},
"media":{"type":"array","items":{"type":"integer"},"minItems":2,"maxItems":26,"description":"run: compare these gallery images as they are, instead of making new ones."},
`+id+`,
"winner":{"type":["integer","null"],"description":"pick: the winning media ID, or null to clear."},
"rating":{"enum":["like","dislike","neutral"],"description":"rate: the comparison's rating."}`, `"action"`),
			Description: "Run a side-by-side comparison, lettered A, B, C, that changes one thing (seed, prompt, size, model or a LoRA's strength), lists each variant or sets existing gallery images side by side; then pick its winner, rate it or run it again."},
	}
}

func (s *service) toolCall(actions ...string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		return s.compareAction(ctx, a, raw, actions)
	}
}

func (s *service) compareAction(ctx context.Context, a store.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		Action   string         `json:"action"`
		Title    string         `json:"title"`
		Prompt   string         `json:"prompt"`
		Source   *int64         `json:"source"`
		Vary     *variation     `json:"vary"`
		Variants []variantInput `json:"variants"`
		ID       int64          `json:"id"`
		Winner   *int64         `json:"winner"`
		Rating   string         `json:"rating"`
		Query    string         `json:"query"`
		Media    []int64        `json:"media"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.ToolError{Message: "Choose " + strings.Join(actions, ", ")}
	}
	values := map[string]string{"id": strconv.FormatInt(args.ID, 10)}
	switch args.Action {
	case "run":
		input := runInput{Title: args.Title, Prompt: args.Prompt, SourceID: args.Source, Variants: args.Variants, Vary: args.Vary, MediaIDs: args.Media}
		if len(args.Media) > 0 {
			out, err := s.fromMedia(ctx, a, input)
			if errors.Is(err, errInput) {
				return nil, plugin.ToolError{Message: "Give 2 to 26 distinct gallery images, without variants, vary or source"}
			}
			return out, err
		}
		out, err := s.create(ctx, a, runInput{Title: args.Title, Prompt: args.Prompt, SourceID: args.Source, Variants: args.Variants, Vary: args.Vary}, nil)
		if errors.Is(err, errInput) || errors.Is(err, errConflict) {
			return nil, plugin.ToolError{Message: "Give a prompt and 2 to 26 variants of image or video models, or one axis to vary"}
		}
		return out, err
	case "list":
		return plugin.Invoke(ctx, s.list, a, http.MethodGet, "/?q="+url.QueryEscape(args.Query), nil, nil)
	case "get":
		return plugin.Invoke(ctx, s.detail, a, http.MethodGet, "/", values, nil)
	case "pick":
		return plugin.Invoke(ctx, s.winner, a, http.MethodPut, "/", values, map[string]*int64{"mediaId": args.Winner})
	case "rate":
		return plugin.Invoke(ctx, s.edit, a, http.MethodPatch, "/", values, map[string]string{"rating": args.Rating})
	case "again":
		return plugin.Invoke(ctx, s.again, a, http.MethodPost, "/", values, nil)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action}
}
