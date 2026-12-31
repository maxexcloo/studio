package radiance

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Preset is a preset someone chose in place of a text model, with the ID that names it. Its setup
// holds for its model and its fallback alone: work that moves to any other model leaves it behind.
type Preset struct {
	ID string
	settings.ChatPreset
}

// Choice is a model chosen to write or read images, with what chose it.
type Choice struct {
	Model
	// Preset is the preset that chose the model, or nil where it was named itself.
	Preset *Preset `json:"-"`
	// Why is why the account's writer is this model (Assistant.Prefers).
	Why statistics.ModelReason `json:"-"`
}

// Named is what names the model to a writer: the preset that chose it, else its ID.
func (c Choice) Named() string {
	if c.Preset != nil {
		return c.Preset.ID
	}
	return c.ID
}

// Variety tells a writer how far a batch's prompts should differ, by a chat's or preset's Variety.
var Variety = map[string]string{
	"low":  " Keep the prompts of one batch close to one another: the same subject, composition and setting, varying only small details such as pose, expression or lighting, unless the person asks otherwise.",
	"high": " Make the prompts of one batch clearly different from one another: vary the subject's look, the composition, camera angle, setting, time of day, lighting and palette, while keeping everything the person asked for.",
}

type accountKey struct{}

// WithAccount says whom the assistant's calls made with ctx write for, whose access decides the
// presets they may use. Without one a call has no uncensored preset.
func WithAccount(ctx context.Context, a accounts.Account) context.Context {
	return context.WithValue(ctx, accountKey{}, a)
}

func accountOf(ctx context.Context) accounts.Account {
	a, _ := ctx.Value(accountKey{}).(accounts.Account)
	return a
}

type presetKey struct{}

// WithPreset has calls made with ctx to the preset's model carry its setup.
func WithPreset(ctx context.Context, p *Preset) context.Context {
	return context.WithValue(ctx, presetKey{}, p)
}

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
// last. Without a preset for model both are as given.
func Prepared(ctx context.Context, model string, messages []ChatMessage) (context.Context, []ChatMessage) {
	p := presetOf(ctx, model)
	if p == nil {
		return ctx, messages
	}
	ctx = WithSampling(ctx, p.Temperature, p.TopP)
	standing := ""
	if instructions := strings.TrimSpace(p.Instructions); instructions != "" {
		standing = "Standing instructions for what you write, which hold as far as the task and reply format after them allow:\n" + instructions + "\n\n"
	}
	if variety := strings.TrimSpace(Variety[p.Variety]); variety != "" {
		standing += variety + "\n\n"
	}
	if standing == "" || len(messages) == 0 {
		return ctx, messages
	}
	messages = slices.Clone(messages)
	messages[0].Content = standing + messages[0].Content
	return ctx, messages
}

// chosen is the model a setting comes to, with the preset where it names one. A preset that is gone
// or, like a model, that the call's account may not use counts as unset.
func (a *Assistant) chosen(ctx context.Context, id string) (string, *Preset) {
	if !settings.IsPreset(id) {
		if account := accountOf(ctx); id != "" && account.ID != 0 && !account.Access.Features["uncensoredModels"] &&
			(models.NamedUncensored(id) || a.Restricted != nil && a.Restricted(ctx, id)) {
			return "", nil
		}
		return id, nil
	}
	if a.Presets == nil {
		return "", nil
	}
	p, err := a.Presets(ctx, accountOf(ctx), id)
	if err != nil {
		if !errors.Is(err, settings.ErrPreset) {
			slog.Warn("Studio could not read a text model preset", "error", err)
		}
		return "", nil
	}
	return p.Model, &Preset{id, p}
}

// preset is the preset model was chosen by for the call (For), or nil where a setting names the
// model itself or the assistant picked another.
func (a *Assistant) preset(ctx context.Context, model string) *Preset {
	if own, _ := ctx.Value(preferredKey{}).(Choice); own.Preset != nil && own.ID == model {
		return own.Preset
	}
	if usual, p, _ := a.pick(ctx); p != nil && usual == model {
		return p
	}
	return nil
}

// Named is what names model for a later call to write as this one would: the preset it was chosen
// by, else its own ID.
func (a *Assistant) Named(ctx context.Context, model string) string {
	if p := a.preset(ctx, model); p != nil {
		return p.ID
	}
	return model
}

// Default is the Text model as set, which may be a preset's ID, and the model it comes to; both are
// empty where it is unset or a preset the call's account may not use.
func (a *Assistant) Default(ctx context.Context) (id, model string) {
	id = a.text()
	if model, _ = a.chosen(ctx, id); model == "" {
		return "", ""
	}
	return id, model
}

// AsPreset has ask answer messages with model as the preset it was chosen by sets it up, turning to
// the preset's fallback where it fails or refuses (Try). Without a preset it only asks.
func (a *Assistant) AsPreset(ctx context.Context, model string, messages []ChatMessage, ask func(context.Context) (string, error)) (string, error) {
	return a.Try(ctx, a.preset(ctx, model), messages, ask)
}

// Try has ask answer messages with p's model under its setup, and then its fallback where that fails
// or refuses. The first failure stands where the fallback can't answer either.
func (a *Assistant) Try(ctx context.Context, p *Preset, messages []ChatMessage, ask func(context.Context) (string, error)) (string, error) {
	if p == nil {
		return ask(ctx)
	}
	reply, err := ask(WithPreset(ctx, p))
	if err == nil && !Declined(WithoutThinking(reply), nil) {
		return reply, nil
	}
	if other, ok := a.Fallback(ctx, p, messages, err); ok {
		return other, nil
	}
	return reply, err
}

// Fallback answers messages with the preset's fallback model, under the same setup, after its own
// failed with why or refused. ok is false where it has none, or that one can't answer or refuses too,
// or can't read the messages' images. Background work leaves a Radiance one to whoever is here.
func (a *Assistant) Fallback(ctx context.Context, p *Preset, messages []ChatMessage, why error) (reply string, ok bool) {
	model := p.FallbackModel
	if model == "" || ctx.Err() != nil {
		return "", false
	}
	slog.Info("A preset's fallback model writes", "job", Job(ctx), "trace", Trace(ctx), "model", p.Model, "fallback", model, "error", why)
	ctx = Because(WithPreset(unfitted(ctx), p.Backup()), model, statistics.ReasonFallback)
	var err error
	switch {
	case modelnames.IsCloud(model):
		if slices.ContainsFunc(messages, func(m ChatMessage) bool { return len(m.Images) > 0 }) && !a.cloudReads(ctx, model) {
			return "", false
		}
		reply, ok, err = a.ask(Fit(ctx, Model{ID: model}), model, false, statistics.ReasonFallback, messages)
	case a.LocalChat != nil && !a.here(ctx):
		reply, err = a.LocalChat(ctx, accountOf(ctx), model, messages)
		ok = err == nil
	}
	if err != nil || ok && Declined(reply, nil) {
		slog.Warn("A preset's fallback model didn't answer either", "job", Job(ctx), "trace", Trace(ctx), "model", model, "error", err)
		return "", false
	}
	return reply, ok
}

// Backup is the preset as its fallback answers it: the same setup on that model, with none after it.
func (p *Preset) Backup() *Preset {
	backup := *p
	backup.Model, backup.FallbackModel = p.FallbackModel, ""
	return &backup
}

// cloudReads reports whether the gateway says a cloud model reads images.
func (a *Assistant) cloudReads(ctx context.Context, model string) bool {
	if a.CloudModels == nil {
		return false
	}
	models, err := a.CloudModels(ctx)
	return err == nil && ModelNamed(models, model).Capabilities.ImageInput
}

// LocalChat is Assistant.LocalChat on client: a chat model the account may use answers, loaded if
// need be, where it can read what it is shown.
func LocalChat(client *Client, db *models.Store) func(context.Context, accounts.Account, string, []ChatMessage) (string, error) {
	return func(ctx context.Context, account accounts.Account, model string, messages []ChatMessage) (string, error) {
		models, err := client.Catalogue(ctx, db, account)
		if err != nil {
			return "", err
		}
		m := ModelNamed(models, model)
		seeing := slices.ContainsFunc(messages, func(m ChatMessage) bool { return len(m.Images) > 0 })
		if !m.Capabilities.Chat || seeing && !m.Capabilities.ImageInput {
			return "", ErrNoModel
		}
		reply, err := Begin(Fit(ctx, m), m, LoadLimit, false, func(ctx context.Context) (ChatMessage, error) {
			return Ask(ctx, client, m.ID, messages, nil, nil)
		})
		return WithoutThinking(reply.Content), err
	}
}

// unfitted is ctx without what Fit readied it with for another model.
func unfitted(ctx context.Context) context.Context {
	return context.WithValue(WithReasoningEffort(ctx, ""), formatKey{}, nil)
}

// presetEffort is the reasoning effort ctx's preset asks of model, or "".
func presetEffort(ctx context.Context, model string) string {
	if p := presetOf(ctx, model); p != nil {
		return p.effort()
	}
	return ""
}
