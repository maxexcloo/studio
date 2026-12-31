package tools

import (
	"context"

	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// promptStep is a step of a prompt's history as tools give it: its words only where it changed them.
type promptStep struct {
	Step     provenance.PromptStepKind `json:"step"`
	Model    string                    `json:"model,omitempty"`
	Detail   string                    `json:"detail,omitempty"`
	Prompt   string                    `json:"prompt,omitempty"`
	Negative string                    `json:"negative,omitempty"`
}

// PromptHistory is the steps a prompt took, as a tool shows them.
func PromptHistory(ctx context.Context, names *models.Store, h provenance.PromptHistory) []promptStep {
	var out []promptStep
	prompt, negative := "", ""
	for _, step := range prompthistory.Shown(ctx, names, h) {
		p := promptStep{Step: step.Step, Model: step.ModelName, Detail: step.Detail}
		if step.Prompt != prompt {
			p.Prompt, prompt = step.Prompt, step.Prompt
		}
		if step.Negative != negative {
			p.Negative, negative = step.Negative, step.Negative
		}
		out = append(out, p)
	}
	return out
}
