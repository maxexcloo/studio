package asking

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// usualLevels are the levels of a Radiance model that thinks and whose card lists none, as its template takes any
// word.
var usualLevels = []string{"off", "low", "medium", "high"}

// ThinkingLevels are the levels (settings.Thinkings) a person can set a model to think at, least first, and none
// for one that doesn't think. A Radiance model has those its card lists but minimal, which Radiance lists for every
// model and mostly reads as off. A cloud model has them all, as gateways don't say; one it refuses gives way to the
// next below it that it takes.
func ThinkingLevels(m radiance.Model) []string {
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

// nearest is the level to ask a model that has only levels for where it refused another: the hardest below it that
// thinks, else the least above.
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

// levelRemembered is how long a refused level is asked at another without trying it first, as an administrator may
// yet map it to one the model has.
const levelRemembered = time.Hour

type refusedLevel struct {
	server       Server
	model, level string
}

type insteadOf struct {
	level string
	until time.Time
}

// refusedLevels are the levels Radiance has refused, by refusedLevel, each with what it is asked at (insteadOf).
var refusedLevels sync.Map

// Instead is what each level server lately refused of model is asked at in its place.
func Instead(server Server, model string) map[string]string {
	out := map[string]string{}
	for _, level := range settings.Thinkings {
		if other := remembered(server, model, level); other != "" {
			out[level] = other
		}
	}
	return out
}

func remembered(server Server, model, level string) string {
	kept, _ := refusedLevels.Load(refusedLevel{server, model, level})
	if other, ok := kept.(insteadOf); ok && time.Now().Before(other.until) {
		return other.level
	}
	return ""
}

// stepped has ask, a request at ctx's effort, go again at the nearest level its model has where Radiance refuses that
// one, before any of the reply comes. Each goes as it was chosen first, as the fleet file may turn a level its
// model's card doesn't list into one it does (reasoning-effort-map), and one refused is remembered for a while. A
// gateway's refusals are for whoever asks it.
func stepped[T any](ctx context.Context, server Server, model string, ask func(context.Context) (T, error)) (T, error) {
	effort := ReasoningEffort(ctx)
	if server.IsGateway() || effort == "" {
		return ask(ctx)
	}
	if other := remembered(server, model, effort); other != "" {
		if reply, err := ask(WithReasoningEffort(ctx, other)); !refusesLevel(err) {
			return reply, err
		}
		// The model's levels have changed since, so it may take the one chosen now.
		refusedLevels.Delete(refusedLevel{server, model, effort})
	}
	reply, err := ask(ctx)
	if !refusesLevel(err) {
		return reply, err
	}
	card, cardErr := server.Card(ctx, model)
	if cardErr != nil {
		return reply, err
	}
	other := nearest(ThinkingLevels(card), effort)
	if other == effort {
		return reply, err
	}
	slog.Info("A model doesn't take a thinking level; it is asked at the nearest it has", "model", model, "level", effort, "instead", other)
	refusedLevels.Store(refusedLevel{server, model, effort}, insteadOf{other, time.Now().Add(levelRemembered)})
	return ask(WithReasoningEffort(ctx, other))
}

// refusesLevel reports whether Radiance refused a request as its model's template doesn't take its effort.
func refusesLevel(err error) bool {
	e, ok := errors.AsType[*radiance.HTTPError](err)
	return ok && e.Status == http.StatusBadRequest && e.Code == "unsupported_value" && strings.Contains(e.Message, "is not a level")
}

// WithReasoningEffort sets the reasoning_effort of chat calls made with ctx, as OpenAI names it:
// none, minimal, low, medium, high, xhigh or max.
func WithReasoningEffort(ctx context.Context, effort string) context.Context {
	return context.WithValue(ctx, effortKey{}, effort)
}

// ReasoningEffort returns the effort WithReasoningEffort set on ctx, or "".
func ReasoningEffort(ctx context.Context) string {
	effort, _ := ctx.Value(effortKey{}).(string)
	return effort
}

type effortKey struct{}
