// Package promptlist is the prompts a generate call lists: reading and changing them in the call's arguments, and
// telling which repeat an earlier one or lean on another. It calls no model; package writer has one write them again.
package promptlist

import (
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/conversing"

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

// Whole is a generate call from when Chat left scenes to other writers, which asked for scenes with the prompts its result says were written for them,
// and any other call as it is.
func Whole(call radiance.ChatFunction, result string) radiance.ChatFunction {
	var args map[string]json.RawMessage
	if call.Name != "generate" || json.Unmarshal([]byte(call.Arguments), &args) != nil || args["scenes"] == nil {
		return call
	}
	var made struct{ Jobs []struct{ Prompt string } }
	_ = json.Unmarshal([]byte(result), &made)
	var written []string
	for _, job := range made.Jobs {
		if job.Prompt != "" && !slices.Contains(written, job.Prompt) {
			written = append(written, job.Prompt)
		}
	}
	delete(args, "scenes")
	arguments, err := json.Marshal(args)
	if len(written) > 0 {
		arguments, err = With(args, written)
	}
	if err == nil {
		call.Arguments = string(arguments)
	}
	return call
}

// Calls tells of a thread's calls what its model is sent of them. generates and mutates tell which tools do.
func Calls(generates, mutates func(tool string) bool) conversing.Calls {
	return conversing.Calls{Generates: generates, Mutates: mutates, Whole: Whole, Prompts: Of}
}
