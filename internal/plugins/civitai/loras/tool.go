package loras

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

var installActions = []string{"install", "check_updates", "run", "runs", "cancel_run"}

// asksInstall holds Civitai LoRA installs in Chat until the administrator allows them; the other
// actions run without waiting.
func asksInstall(raw json.RawMessage) bool {
	var args struct {
		Action string `json:"action"`
	}
	return json.Unmarshal(raw, &args) == nil && (args.Action == "install" || args.Action == "run")
}

func (s *Service) installTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string `json:"action"`
		Version  int64  `json:"version"`
		Replaces string `json:"replaces"`
		Kind     string `json:"kind"`
		Model    string `json:"model"`
		Prompt   string `json:"prompt"`
		Media    int64  `json:"media"`
		ID       int64  `json:"id"`
		Loras    []struct {
			Version  int64    `json:"version"`
			Strength *float64 `json:"strength"`
		} `json:"loras"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !slices.Contains(installActions, args.Action) {
		return nil, plugin.Choose(installActions)
	}
	switch args.Action {
	case "check_updates":
		return s.CheckNow(ctx, a, plugin.None{})
	case "runs":
		return s.Runs(ctx, a, plugin.None{})
	case "cancel_run":
		return s.CancelRun(ctx, a, runRef{args.ID})
	case "run":
		form := runForm{Media: args.Media, Kind: cmp.Or(args.Kind, "image"), Model: args.Model, Request: jobs.JobInput{Prompt: args.Prompt}}
		for _, lora := range args.Loras {
			strength := 1.0
			if lora.Strength != nil {
				strength = *lora.Strength
			}
			form.Loras = append(form.Loras, runLora{Version: lora.Version, Strength: strength})
		}
		return s.RunWhenReady(ctx, a, form)
	}
	return s.Install(ctx, a, installation{Version: args.Version, Replaces: args.Replaces})
}

// Tool is the tool that installs LoRAs, runs what waits for them and looks for newer ones.
func (s *Service) Tool() plugin.Tool {
	return plugin.Tool{Title: "Install from Civitai", Admin: true, Mutates: true, Asks: asksInstall, Call: s.installTool, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(installActions...)+`,"description":"install a LoRA version into the Library; check_updates looks for newer versions of the Library's Civitai LoRAs; run installs the LoRAs a prompt needs and generates once they land; runs lists those waiting; cancel_run drops one."},
"version":{"type":"integer","description":"install: the model version, from civitai's model action."},
"replaces":{"type":"string","description":"install: the Library LoRA this version updates."},
"kind":{"enum":["image","video"],"description":"run: what to make, an image by default."},
"model":{"type":"string","description":"run: the Studio model, one that takes the LoRAs' base model."},
"prompt":{"type":"string","description":"run: the prompt."},
"loras":{"type":"array","maxItems":10,"items":{"type":"object","additionalProperties":false,"required":["version"],"properties":{"version":{"type":"integer"},"strength":{"type":"number"}}},"description":"run: the Civitai LoRA versions it takes, at strength 1 unless given."},
"media":{"type":"integer","description":"run: the Civitai image or video it recreates."},
"id":{"type":"integer","description":"cancel_run: the waiting run."}`, `"action"`),
		Description: "Install a Civitai LoRA version into the Library, generate with LoRAs as soon as they install, or check the Library's Civitai LoRAs for newer versions. Only when the user asks; never poll."}
}
