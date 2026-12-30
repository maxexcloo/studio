package fleet

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Tools load and unload Radiance's models and LoRAs.
func (s *Service) Tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{"fleet": {Title: "Fleet", Admin: true, Mutates: true, Call: s.tool, InputSchema: plugin.Schema(`
"action":{"enum":["load","park","unload","pin","unpin","lora_on","lora_off","reload"],"description":"Load, park, unload, pin or unpin a Radiance model, turn a LoRA Studio manages on or off in Radiance, or reload Radiance's fleet file."},
"name":{"type":"string","description":"The model or LoRA (not needed for reload)."}`, `"action"`),
		Description: "Load, park, unload, pin or unpin a Radiance model, turn a managed LoRA on or off, or reload Radiance. Only when the user asks."}}
}

func (s *Service) tool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string `json:"action"`
		Name   string `json:"name"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "reload":
		return s.ReloadRadiance(ctx, a, plugin.None{})
	case "lora_on", "lora_off":
		return s.loras.SetAdapter(ctx, a, args.Name, args.Action == "lora_on")
	}
	if args.Name == "" {
		return nil, plugin.ToolError{Message: "Name the model or LoRA"}
	}
	return s.ModelAction(ctx, a, modelActionForm{args.Name, args.Action})
}
