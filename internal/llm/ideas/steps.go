package ideas

import (
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Steps is n ideas for a brief as steps of Prompt History, failing where fewer could be used.
func (c Compiler) Steps(ctx context.Context, b Brief, n int) ([]provenance.PromptStep, error) {
	plan, err := c.Choose(ctx, b, n)
	if err != nil {
		return nil, err
	}
	if len(plan.Ideas) < n {
		slog.Warn("A text model named too few usable ideas", "wanted", n, "usable", len(plan.Ideas))
		return nil, asking.ErrUnusable
	}
	steps := make([]provenance.PromptStep, n)
	for i := range steps {
		steps[i] = plan.Step(i)
	}
	return steps, nil
}
