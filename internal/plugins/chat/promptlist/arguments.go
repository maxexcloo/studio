// Package promptlist is the prompts a generate call lists: reading and changing them in the call's arguments, and
// telling which repeat an earlier one or lean on another. It calls no model; package writer has one write them again.
package promptlist

import (
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// Max is how many prompts one generate call queues.
const Max = 100

// Of are the prompts a generate call's arguments queue.
func Of(arguments string) []string {
	var args struct {
		Prompt  string   `json:"prompt"`
		Prompts []string `json:"prompts"`
	}
	if json.Unmarshal([]byte(arguments), &args) != nil {
		return nil
	}
	if args.Prompt != "" {
		return append([]string{args.Prompt}, args.Prompts...)
	}
	return args.Prompts
}

// Earlier are the prompts of the generate calls among earlier ones.
func Earlier(earlier []radiance.ChatCall) []string {
	var out []string
	for _, call := range earlier {
		if call.Function.Name == "generate" {
			out = append(out, Of(call.Function.Arguments)...)
		}
	}
	return out
}

// With are a generate call's arguments queueing these prompts.
func With(args map[string]json.RawMessage, list []string) (json.RawMessage, error) {
	delete(args, "prompt")
	args["prompts"], _ = json.Marshal(list)
	return json.Marshal(args)
}

// Sharing gives a generate call for scenes that came without a prompt the person's own latest words
// as what every scene shares, as some models leave it empty.
func Sharing(arguments json.RawMessage, scenes int, latest string) json.RawMessage {
	var args map[string]json.RawMessage
	if scenes < 1 || strings.TrimSpace(latest) == "" || json.Unmarshal(arguments, &args) != nil ||
		strings.TrimSpace(strings.Join(Of(string(arguments)), "")) != "" {
		return arguments
	}
	args["prompt"], _ = json.Marshal(latest)
	delete(args, "prompts")
	out, err := json.Marshal(args)
	if err != nil {
		return arguments
	}
	return out
}
