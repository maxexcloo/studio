// Package tools is what every tool shares, Studio's own and the plugins': refusals as a tool words them, readings
// from Administration's actions, a prompt's history, and choosing models and checking requests as generate does. That
// last is internal/generation's to decide, with what it refuses put here as a tool's refusal.
//
// It holds no tool: each is with its subject, a part of internal/httpapi or a plugin.
package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Invalid refuses a call for its arguments, which its caller can mend.
func Invalid(reason string) error { return fmt.Errorf("%w: %s", plugin.ErrToolArguments, reason) }

// LoRASchema is the tool argument that names LoRAs.
const LoRASchema = `"loras":{"type":"array","description":"The LoRAs it runs with, from the loras tool for the model; [] for none.","items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string"},"strength":{"type":"number","description":"Omit for its Library default."}},"required":["name"]}}`

// AsksFor holds a tool's calls whose action is one of these until the person allows them.
func AsksFor(actions ...string) func(json.RawMessage) bool {
	return func(raw json.RawMessage) bool {
		var args struct {
			Action string `json:"action"`
		}
		return json.Unmarshal(raw, &args) == nil && slices.Contains(actions, args.Action)
	}
}

// Read asks for one of Studio's own readings, answering nothing where the server built none.
func Read[In any](ctx context.Context, call plugin.Call[In, any], a accounts.Account, in In) (any, error) {
	if call == nil {
		return nil, nil
	}
	return call(ctx, a, in)
}

// Admin is Studio's Administration actions, none where the server built none.
func Admin(on plugin.Services) plugin.Admin {
	if on.Admin == nil {
		return plugin.Admin{}
	}
	return *on.Admin
}

// ImproveStyles and EnhanceAddOns say what an Enhance level and its add-ons may be, wherever a tool takes them.
const (
	ImproveStyles = "an Improve Prompt style: improve:tidy, improve:enhance, improve:creative, or another improve style ID from library"
	EnhanceAddOns = "guides (follow each model's prompting guide), negative (write a negative prompt), or an improve add-on style ID from library"
)

// NotMade tells an assistant what a tool that queues work has done, beside the jobs.
var NotMade = SayNotMade("")

// SayNotMade is NotMade with what else to give the user, in words that follow "Tell the user what you queued, never
// that it is made".
func SayNotMade(give string) string {
	return "Queued, not made yet. Tell the user what you queued, never that it is made" + give + ". Don't poll; read a job with queue only when asked. Queue nothing further the user didn't ask for: no extra batch, copies or variations of your own."
}
