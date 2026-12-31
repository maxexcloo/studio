package asking

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Preset is a preset someone chose in place of a text model, with the ID that names it. Its setup
// holds for its model and its fallback alone: work that moves to any other model leaves it behind.
type Preset struct {
	ID string
	settings.ChatPreset
}

// Variety tells a writer how far a batch's prompts should differ, by a chat's or preset's Variety.
var Variety = map[string]string{
	"low":  " Keep the prompts of one batch alike but for small details, unless the person asks otherwise.",
	"high": " Make the prompts of one batch as unlike one another as what the person asked for allows, in how they look as well as what they show.",
}

type presetKey struct{}

// WithPreset has calls made with ctx to the preset's model carry its setup.
func WithPreset(ctx context.Context, p *Preset) context.Context {
	return context.WithValue(ctx, presetKey{}, p)
}

// uncensoredSuffix ends the ID of a cloud model's uncensored version.
const uncensoredSuffix = "-uncensored"

// presetOf is ctx's preset where the call is to its model, or to that one's uncensored version, which
// may take on what it refuses.
func presetOf(ctx context.Context, model string) *Preset {
	p, _ := ctx.Value(presetKey{}).(*Preset)
	if p == nil || model != p.Model && model != p.Model+uncensoredSuffix {
		return nil
	}
	return p
}

// FallsBack reports whether ctx's preset has its own fallback for what model refuses, which then
// goes before the model's uncensored version.
func FallsBack(ctx context.Context, model string) bool {
	p := presetOf(ctx, model)
	return p != nil && p.FallbackModel != ""
}

// effort is the reasoning effort the preset asks of its model as it writes for Studio: its own, else none on a
// cloud model, which would think for longer than the short reply takes, or "" for a local model's own. A chat
// set up by the same preset thinks as chats do.
func (p *Preset) effort() string {
	if p.Thinking == "" && modelnames.IsCloud(p.Model) {
		return "none"
	}
	return strings.Replace(p.Thinking, "off", "none", 1)
}

// thinkingRoom is what a job's reply cap leaves for the reasoning a preset asks for, which counts
// toward it. Each level past high has twice the one before. Radiance cuts a cap to what a model's context leaves.
var thinkingRoom = map[string]int{"minimal": 1000, "low": 2000, "medium": 6000, "high": 12000, "xhigh": 24000, "max": 48000}

type samplingKey struct{}

type sampling struct{ temperature, topP *float64 }

// WithSampling sets how freely chat calls made with ctx write, each part unless nil.
func WithSampling(ctx context.Context, temperature, topP *float64) context.Context {
	return context.WithValue(ctx, samplingKey{}, sampling{temperature, topP})
}

// TopP is the top_p WithSampling set on ctx, or nil where the model keeps its own.
func TopP(ctx context.Context) *float64 {
	set, _ := ctx.Value(samplingKey{}).(sampling)
	return set.topP
}

// Prepared readies a request to model as ctx's preset sets it up: its sampling on the ctx returned,
// and its standing instructions and Variety before Studio's own prompt, whose reply format so comes
// last. Without a preset for model both are as given, as they are for a job that only reads. Variety goes
// to the jobs that write several prompts at once alone.
func Prepared(ctx context.Context, model string, messages []radiance.ChatMessage) (context.Context, []radiance.ChatMessage) {
	p := presetOf(ctx, model)
	job := jobSettings[Job(ctx)]
	if p == nil || job.reads {
		return ctx, messages
	}
	ctx = WithSampling(ctx, p.Temperature, p.TopP)
	standing := ""
	if instructions := strings.TrimSpace(p.Instructions); instructions != "" {
		standing = "Standing instructions for what you write, which hold as far as the task and reply format after them allow:\n" + instructions + "\n\n"
	}
	if variety := strings.TrimSpace(Variety[p.Variety]); variety != "" && job.several {
		standing += variety + "\n\n"
	}
	if standing == "" || len(messages) == 0 {
		return ctx, messages
	}
	messages = slices.Clone(messages)
	messages[0].Content = standing + messages[0].Content
	return ctx, messages
}

// Backup is the preset as its fallback answers it: the same setup on that model, with none after it.
func (p *Preset) Backup() *Preset {
	backup := *p
	backup.Model, backup.FallbackModel = p.FallbackModel, ""
	return &backup
}

// Unfitted is ctx without what Fit readied it with for another model.
func Unfitted(ctx context.Context) context.Context {
	return context.WithValue(WithReasoningEffort(ctx, ""), formatKey{}, nil)
}

// presetEffort is the reasoning effort ctx's preset asks of model, or "".
func presetEffort(ctx context.Context, model string) string {
	if p := presetOf(ctx, model); p != nil {
		return p.effort()
	}
	return ""
}
