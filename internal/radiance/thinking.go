package radiance

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// usualLevels are the levels of a Radiance model that thinks and whose card lists none, as its template takes any
// word.
var usualLevels = []string{"off", "low", "medium", "high"}

// ThinkingLevels are the levels (settings.Thinkings) a person can set a model to think at, least first, and none
// for one that doesn't think. A Radiance model has those its card lists but minimal, which Radiance lists for every
// model and mostly reads as off. A cloud model has them all, as gateways don't say; one it refuses gives way to the
// next below it that it takes.
func (m Model) ThinkingLevels() []string {
	switch {
	case !m.Capabilities.Reasoning:
		return []string{}
	case modelnames.IsCloud(m.ID):
		return slices.Clone(settings.Thinkings[1:])
	case len(m.Capabilities.ReasoningEfforts) == 0:
		return slices.Clone(usualLevels)
	}
	return slices.DeleteFunc(slices.Clone(settings.Thinkings[1:]), func(level string) bool {
		return level == "minimal" || !slices.Contains(m.Capabilities.ReasoningEfforts, strings.Replace(level, "off", "none", 1))
	})
}

// nearest is the level a model that has only levels thinks at where someone chose another: the hardest below it
// that thinks, else the least above. Radiance refuses a request for any other. The browser shows the same
// (levelAt, frontend/src/features/models/thinking.ts).
func nearest(levels []string, chosen string) string {
	at := slices.Index(settings.Thinkings, chosen)
	if at < 0 || slices.Contains(levels, chosen) {
		return chosen
	}
	thinks := func(level string) bool {
		return level != "off" && level != "minimal" && slices.Contains(levels, level)
	}
	for _, level := range slices.Backward(settings.Thinkings[:at]) {
		if thinks(level) {
			return level
		}
	}
	if i := slices.IndexFunc(settings.Thinkings[at:], thinks); i >= 0 {
		return settings.Thinkings[at+i]
	}
	return chosen
}

// thinking is ctx with its effort one that model takes, as its card says. A gateway doesn't say, so whoever asks one
// finds out.
func (c *Client) thinking(ctx context.Context, model string) context.Context {
	effort := ReasoningEffort(ctx)
	if effort == "" || effort == "none" || c.upstream != "" {
		return ctx
	}
	card, err := c.card(ctx, model)
	if err != nil {
		return ctx
	}
	return WithReasoningEffort(ctx, nearest(card.ThinkingLevels(), effort))
}
