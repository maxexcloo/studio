// Package tools is Studio's own tools, which Chat and MCP offer beside the plugins' tools.
package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type services struct{ plugin.Services }

// Studio is every core tool, built on the services plugins receive.
func Studio(s plugin.Services) map[string]plugin.Tool {
	core := services{s}
	tools := map[string]plugin.Tool{}
	for _, group := range []map[string]plugin.Tool{core.accountTools(), core.adminTools()} {
		maps.Copy(tools, group)
	}
	return tools
}

// Invalid refuses a call for its arguments, which its caller can mend.
func Invalid(reason string) error { return fmt.Errorf("%w: %s", plugin.ErrToolArguments, reason) }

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
