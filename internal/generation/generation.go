// Package generation is what Studio decides between a request for media and the jobs that make it:
// the model it runs on, its LoRAs, recipe, size and Taste, and how its jobs are admitted. The web
// app's routes (httpapi) and the tools Chat and MCP offer (tools) are both adapters over it: they
// read a request, call Service and put its answer, or refusal, in their own form.
package generation

import (
	"github.com/maxexcloo/studio/internal/plugin"
)

// Service is Studio's generation, on the services plugins receive.
type Service struct {
	plugin.Services
	// kept is what Once read; nil reads afresh for each choice.
	kept *snapshot
}

// Invalid refuses a request for what it asks, which the caller can mend. A route answers it 400 and
// a tool as wrong arguments.
type Invalid struct {
	// Rule is the rule that refused it, such as "taste", empty for a plain mistake.
	Rule   string
	Reason string
}

func (e Invalid) Error() string { return e.Reason }

// Unavailable says Studio has no model for what was asked, however it is put.
type Unavailable struct{ Message string }

func (e Unavailable) Error() string { return e.Message }

func invalid(reason string) error { return Invalid{Reason: reason} }
