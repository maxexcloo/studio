package compare

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) compareTool() plugin.Tool {
	variant := `{"type":"object","additionalProperties":false,"properties":{"label":{"type":"string"},"kind":{"enum":["image","video","cloud.image","cloud.video"]},"model":{"type":"string"},"settings":{"type":"object"}},"required":["kind","model"]}`
	return plugin.Tool{Title: "Compare", Generates: true, Mutates: true, Call: s.toolCall,
		Description: "Run a side-by-side comparison, lettered A, B, C, that changes one thing (seed, prompt, size, model or a LoRA's strength) or lists each variant; then list comparisons, read one, pick its winner, rate it or run it again.",
		InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["run","list","get","pick","rate","again"]},
"title":{"type":"string"},
"prompt":{"type":"string"},
"source":{"type":"integer","description":"run: the gallery item this comparison starts from."},
"vary":{"type":"object","additionalProperties":false,"properties":{"axis":{"enum":["seed","prompt","size","model","strength"]},"base":` + variant + `,"values":{"type":"array","minItems":2,"maxItems":26},"lora":{"type":"string","description":"strength: the LoRA to vary."}},"required":["axis","base","values"]},
"variants":{"type":"array","minItems":2,"maxItems":26,"items":` + variant + `},
"id":{"type":"integer","description":"The comparison."},
"winner":{"type":["integer","null"],"description":"pick: the winning media id, or null to clear."},
"rating":{"enum":["like","dislike","neutral"]},
"query":{"type":"string"}},"required":["action"]}`)}
}

func (s *service) toolCall(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	values := map[string]string{"id": strconv.FormatInt(args.ID, 10)}
	switch args.Action {
	case "run":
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
