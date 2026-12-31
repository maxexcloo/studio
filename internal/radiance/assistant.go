package radiance

import (
	"cmp"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// cloudRest is how long the assistant stays on Radiance after its cloud model is out: long enough
// that an outage costs one slow ask rather than every ask, short enough to return soon after.
// A provider's limit rests until the reset it names, when it names one.
const cloudRest = 5 * time.Minute

// blipRest is how long it stays there after a gateway that dropped, can't be reached or is restarting.
const blipRest = 30 * time.Second

// CloudWait is how long a cloud ask, its retries included, may take before the cloud model counts
// as out: long enough for a slow reply, since only failures should send work to Radiance.
var CloudWait = 45 * time.Second

// Assistant chooses the chat model that writes next steps and outlines results and reads images from
// Administration › Models' roles: Model is Text, for a person; Away is Background Text, for background
// work while nobody is here (Unattended); and Vision reads images, always on Radiance. An account's
// own Text goes before Model (Prefers). A cloud model is answered by CloudChat, and either text role
// may name a preset offered to everyone, whose setup and fallback its calls then take (AsPreset).
// With no Vision model chosen, a text model that reads images does.
type Assistant struct {
	Model  string
	Away   string
	Vision string
	// CloudChat answers a cloud model through the Cloud plugin's chat gateway, which retries blips
	// itself, and CloudModels lists the gateway's models with whether each reads images; nil without
	// the gateway.
	CloudChat   func(ctx context.Context, model string, messages []ChatMessage) (string, error)
	CloudModels func(ctx context.Context) ([]Model, error)
	// LocalModels is Radiance's models an account may use, so its pictures only go to a cloud model nobody
	// chose where none of these reads them; nil without them.
	LocalModels func(ctx context.Context, account accounts.Account) ([]Model, error)
	// Presets is the preset an ID names for an account, or settings.ErrPreset, and LocalChat has a
	// Radiance model the account may use answer as a preset's fallback; nil without either.
	Presets   func(ctx context.Context, account accounts.Account, id string) (settings.ChatPreset, error)
	LocalChat func(ctx context.Context, account accounts.Account, model string, messages []ChatMessage) (string, error)
	// Restricted reports whether Library marks a model uncensored, which an account without Uncensored
	// Models never writes with; nil tells by its name alone.
	Restricted func(ctx context.Context, model string) bool
	// Unattended reports whether nothing but Dream is running or queued, so nobody is here.
	Unattended func(ctx context.Context) bool

	// roles guards Model, Away and Vision, which SetModels changes while Studio runs.
	roles sync.RWMutex
	mu    sync.Mutex
	// until is when each cloud model that went out may be asked again.
	until map[string]time.Time
	// day and done count the background tasks the away model took on today.
	counted sync.Mutex
	day     int64
	done    int
}

// For is the chat model a call uses: the account's own (Preferred), else Away for
// background work (WithBackground) while nobody is here, else Model. away says the call is Away's.
func (a *Assistant) For(ctx context.Context) (model string, away bool) {
	model, away = a.usual(ctx)
	return cmp.Or(a.Preferred(ctx).ID, model), away
}

type steadyKey struct{}

// WithSteadyModel has background work made with ctx use one model whether or not anyone is here
// (steady).
func WithSteadyModel(ctx context.Context) context.Context {
	return context.WithValue(ctx, steadyKey{}, true)
}

func steady(ctx context.Context) bool { return ctx.Value(steadyKey{}) != nil }

// steady is the model of work made with WithSteadyModel: Background Text's, else Text's.
func (a *Assistant) steady(ctx context.Context) (string, *Preset) {
	if model, preset := a.chosen(ctx, a.away()); model != "" {
		return model, preset
	}
	return a.chosen(ctx, a.text())
}

// loads reports whether a call may load its Radiance model, as nobody waits behind it: the away
// model's, or a steady one's while nobody is here.
func (a *Assistant) loads(ctx context.Context, away bool) bool {
	return away || steady(ctx) && a.Unattended != nil && a.Unattended(ctx)
}

// Answer answers messages with the call's model (For): a cloud one, else, while it is out or none is
// named, the Radiance one Local picks among list's. An account's own model on Radiance gives way to
// the usual cloud one where it fails, or for an uncensored version isn't loaded, unless that is out
// too. It is ErrNoModel without either.
func (a *Assistant) Answer(ctx context.Context, client *Client, list func(context.Context) ([]Model, error), messages []ChatMessage, waiting bool) (string, error) {
	if model, _ := a.For(ctx); modelnames.IsCloud(model) {
		if reply, ok, err := a.AskCloud(Fit(ctx, Model{ID: model}), messages); err != nil || ok {
			return reply, err
		}
	}
	models, err := list(ctx)
	if err != nil {
		return "", err
	}
	ask := func(m Model, limit time.Duration, leave bool) (string, error) {
		return a.AsPreset(ctx, m.ID, messages, func(ctx context.Context) (string, error) {
			reply, err := Begin(Fit(ctx, m), m, limit, leave, func(ctx context.Context) (ChatMessage, error) {
				return Ask(ctx, client, m.ID, messages, nil, nil)
			})
			return WithoutThinking(reply.Content), err
		})
	}
	preferred := a.Preferred(ctx)
	own := preferred.ID
	if usual, _ := a.usual(ctx); own != "" && !modelnames.IsCloud(own) && modelnames.IsCloud(usual) && a.CloudChat != nil && !a.resting(usual) {
		chose(ctx, own, preferred.why())
		// One the account chose is waited on as it loads.
		limit, leave := LocalWait, true
		if preferred.why() == statistics.ReasonAccount {
			limit, leave = LoadLimit, false
		}
		reply, err := ask(ModelNamed(models, own), limit, leave)
		if err == nil || ctx.Err() != nil || Declined("", err) {
			return reply, err
		}
		slog.Info("A Radiance text model isn't ready; the cloud writes", "job", Job(ctx), "model", own, "error", err)
		cloud := WithPreferred(ctx, Choice{})
		if reply, ok, err := a.AskCloud(Fit(cloud, Model{ID: usual}), messages); ok || err != nil {
			return reply, err
		}
	}
	model, ok := a.Local(ctx, models, "", waiting)
	if !ok {
		return "", ErrNoModel
	}
	return ask(ModelNamed(models, model), 0, false)
}

// Listed is a list of models already read, for Answer.
func Listed(models []Model) func(context.Context) ([]Model, error) {
	return func(context.Context) ([]Model, error) { return models, nil }
}

// ErrNoModel is a call no text model can answer now without holding others up.
var ErrNoModel = errors.New("no text model can write now")

// usual is For without the account's preference.
func (a *Assistant) usual(ctx context.Context) (model string, away bool) {
	model, _, away = a.pick(ctx)
	return model, away
}

// pick is usual with the preset the setting names, if it does.
func (a *Assistant) pick(ctx context.Context) (model string, preset *Preset, away bool) {
	if steady(ctx) {
		model, preset = a.steady(ctx)
		return model, preset, false
	}
	if set := a.away(); set != "" && ctx.Value(backgroundKey{}) != nil && a.Unattended != nil && a.Unattended(ctx) {
		if model, preset = a.chosen(ctx, set); model != "" {
			return model, preset, true
		}
	}
	model, preset = a.chosen(ctx, a.text())
	return model, preset, false
}

// why is why usual names the model it does.
func why(ctx context.Context, away bool) statistics.ModelReason {
	switch {
	case steady(ctx):
		return statistics.ReasonDream
	case away:
		return statistics.ReasonAway
	}
	return statistics.ReasonDefault
}

// SetModels sets the Text, Background Text and Vision models as an administrator saves them.
func (a *Assistant) SetModels(text, background, vision string) {
	a.roles.Lock()
	a.Model, a.Away, a.Vision = text, background, vision
	a.roles.Unlock()
}

func (a *Assistant) text() string {
	a.roles.RLock()
	defer a.roles.RUnlock()
	return a.Model
}

func (a *Assistant) away() string {
	a.roles.RLock()
	defer a.roles.RUnlock()
	return a.Away
}

// here reports whether a call is background work while someone is here, which leaves Radiance's
// models to them.
func (a *Assistant) here(ctx context.Context) bool {
	return ctx.Value(backgroundKey{}) != nil && a.Unattended != nil && !a.Unattended(ctx)
}

// AssistantStatus is the model background work uses now and what the away model did today.
type AssistantStatus struct {
	// Away says nothing but Dream is running or queued.
	Away bool `json:"away"`
	// Model writes background work now; Name is a cloud model's readable name.
	Model string `json:"model"`
	Name  string `json:"name,omitempty"`
	// Done counts the background tasks the away model took on today.
	Done int `json:"done"`
}

func (a *Assistant) Status(ctx context.Context) AssistantStatus {
	model, away := a.For(WithBackground(ctx))
	away = away || a.Unattended != nil && a.Unattended(ctx)
	status := AssistantStatus{Away: away, Model: model}
	if modelnames.IsCloud(model) {
		status.Name = modelnames.FromCloudID(model)
	}
	a.counted.Lock()
	if a.day == time.Now().UTC().Unix()/86400 {
		status.Done = a.done
	}
	a.counted.Unlock()
	return status
}

// took records that model takes on a call's work, counting the away model's tasks.
func (a *Assistant) took(model string, away bool) {
	if !away {
		return
	}
	a.counted.Lock()
	defer a.counted.Unlock()
	if day := time.Now().UTC().Unix() / 86400; day != a.day {
		a.day, a.done = day, 0
	}
	a.done++
	slog.Debug("The away assistant model takes background work", "model", model)
}

// AskCloud answers messages with the call's model (For) when it is a cloud one. ok is false when
// it isn't or it is out (it took over CloudWait, was unreachable, rate limited or failed upstream
// within its rest), and a Radiance model chosen by Local answers instead. Other failures, such as
// a rejected key, return.
func (a *Assistant) AskCloud(ctx context.Context, messages []ChatMessage) (reply string, ok bool, err error) {
	if own := a.Preferred(ctx); own.ID != "" {
		if !modelnames.IsCloud(own.ID) {
			return "", false, nil
		}
		if reply, ok, err := a.askPreferred(ctx, own.ID, messages); ok || err != nil || ctx.Err() != nil {
			return reply, ok, cmp.Or(err, ctx.Err())
		}
	}
	model, away := a.usual(ctx)
	return a.askAsPreset(ctx, model, away, why(ctx, away), messages)
}

// askAsPreset is ask with the setup and fallback of the preset model was chosen by. The fallback
// answers while the model is out too, so ok is false only once both are.
func (a *Assistant) askAsPreset(ctx context.Context, model string, away bool, chosen statistics.ModelReason, messages []ChatMessage) (reply string, ok bool, err error) {
	p := a.preset(ctx, model)
	if p == nil || !modelnames.IsCloud(model) {
		return a.ask(ctx, model, away, chosen, messages)
	}
	reply, ok, err = a.ask(WithPreset(ctx, p), model, away, chosen, messages)
	if ok && !Declined(reply, nil) {
		return reply, true, nil
	}
	if other, answered := a.Fallback(ctx, p, messages, err); answered {
		return other, true, nil
	}
	return reply, ok, err
}

// askPreferred answers with the account's own cloud model; ok is false when it fails, for
// the usual model to answer; a refusal is final.
func (a *Assistant) askPreferred(ctx context.Context, model string, messages []ChatMessage) (string, bool, error) {
	reply, ok, err := a.askAsPreset(ctx, model, false, a.Preferred(ctx).why(), messages)
	if Declined("", err) {
		return "", false, err
	}
	if err != nil && ctx.Err() == nil {
		slog.Warn("An account's own text model failed; the usual one answers", "model", model, "error", err)
	}
	return reply, ok, nil
}

// AskVision answers messages carrying images as AskCloud does, with the account's own model or else
// the call's, where the gateway says it reads images. ok is false otherwise, and always while the
// Vision model can read them, for LocalVision to choose a Radiance model instead. With none on
// Radiance that could, a person's images go to the first cloud model that reads them.
func (a *Assistant) AskVision(ctx context.Context, messages []ChatMessage) (reply string, ok bool, err error) {
	seeing, local := a.localEyes(ctx)
	if seeing {
		return "", false, nil
	}
	if own := a.Preferred(ctx); own.Capabilities.ImageInput {
		if !modelnames.IsCloud(own.ID) {
			return "", false, nil
		}
		if reply, ok, err := a.askPreferred(ctx, own.ID, messages); ok || err != nil || ctx.Err() != nil {
			return reply, ok, cmp.Or(err, ctx.Err())
		}
	}
	model, away := a.usual(ctx)
	if !modelnames.IsCloud(model) || a.CloudModels == nil {
		return "", false, nil
	}
	listed, err := a.CloudModels(ctx)
	if err != nil {
		if _, out := cloudOut(err); out {
			return "", false, nil
		}
		return "", false, err
	}
	reads, chosen := func(m Model) bool { return m.Capabilities.ImageInput }, why(ctx, away)
	if i := slices.IndexFunc(listed, func(m Model) bool { return m.ID == model }); i < 0 || !reads(listed[i]) {
		if i = slices.IndexFunc(listed, reads); away || local || i < 0 {
			return "", false, nil
		}
		model, chosen = listed[i].ID, statistics.ReasonVision
	}
	return a.askAsPreset(ctx, model, away, chosen, messages)
}

// ReadsImages reports whether a person's image read (AskVision, else LocalVision) has a model to
// use: a cloud model the gateway says reads images, or a Radiance one among models.
func (a *Assistant) ReadsImages(ctx context.Context, models []Model) bool {
	model, _ := a.Sees(ctx, models)
	return model != ""
}

// Sees is the model a person's image read has with models Radiance's, with why; empty without one.
func (a *Assistant) Sees(ctx context.Context, models []Model) (string, statistics.ModelReason) {
	if m := a.eyes(ctx, models); m.ID != "" {
		return m.ID, m.Why
	}
	if model, ok := a.LocalVision(ctx, models, true); ok {
		return model, statistics.ReasonReady
	}
	if _, model := a.Default(ctx); modelnames.IsCloud(model) && a.CloudChat != nil && a.CloudModels != nil {
		if listed, err := a.CloudModels(ctx); err == nil {
			if ModelNamed(listed, model).Capabilities.ImageInput {
				return model, statistics.ReasonDefault
			}
			if i := slices.IndexFunc(listed, func(m Model) bool { return m.Capabilities.ImageInput }); i >= 0 {
				return listed[i].ID, statistics.ReasonReady
			}
		}
	}
	return "", ""
}

// localEyes reports whether Radiance reads images for the call: with the Vision model, or with any
// that does, which keeps them from a cloud model nobody chose. A Radiance that can't be asked is
// taken to have the Vision model, so its failure is said rather than sent elsewhere.
func (a *Assistant) localEyes(ctx context.Context) (vision, any bool) {
	if a.LocalModels == nil {
		return a.sight() != "", a.sight() != ""
	}
	models, err := a.LocalModels(ctx, accountOf(ctx))
	if err != nil {
		slog.Warn("Studio could not list Radiance's vision models", "error", err)
		return a.sight() != "", a.sight() != ""
	}
	return a.eyes(ctx, models).ID != "", slices.ContainsFunc(models, Model.reads)
}

func (a *Assistant) sight() string {
	a.roles.RLock()
	defer a.roles.RUnlock()
	return a.Vision
}

// reads reports whether a model is a chat model that reads images.
func (m Model) reads() bool { return m.Capabilities.Chat && m.Capabilities.ImageInput }

// eyes is the Vision model among models with why, or its uncensored version for an account that
// prefers those; empty where neither is there to read.
func (a *Assistant) eyes(ctx context.Context, models []Model) Choice {
	vision := a.sight()
	if vision == "" {
		return Choice{}
	}
	if m := ModelNamed(models, versionOf(ctx, vision)); m.reads() {
		return Choice{Model: m, Why: statistics.ReasonUncensored}
	}
	if m := ModelNamed(models, vision); m.reads() {
		return Choice{Model: m, Why: statistics.ReasonDefault}
	}
	return Choice{}
}

func (a *Assistant) ask(ctx context.Context, model string, away bool, chosen statistics.ModelReason, messages []ChatMessage) (reply string, ok bool, err error) {
	a.mu.Lock()
	resting := time.Now().Before(a.until[model])
	a.mu.Unlock()
	if !modelnames.IsCloud(model) || a.CloudChat == nil || resting {
		return "", false, nil
	}
	noteWriterModel(ctx, model)
	reply, err = a.cloudChat(Because(ctx, model, chosen), model, messages)
	rest, out := cloudOut(err)
	if err != nil && ctx.Err() != nil {
		// The caller's own time ran out, which says nothing about the cloud model.
		return "", false, ctx.Err()
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	switch {
	case err == nil:
		if _, out := a.until[model]; out {
			delete(a.until, model)
			slog.Info("The cloud assistant model answers again", "model", model)
		}
		a.took(model, away)
		return reply, true, nil
	case out:
		if _, out := a.until[model]; !out {
			slog.Warn("The cloud assistant model is out; Radiance chat models answer for now", "model", model, "for", rest, "error", err)
		}
		if a.until == nil {
			a.until = map[string]time.Time{}
		}
		a.until[model] = time.Now().Add(rest)
		return "", false, nil
	}
	return "", false, err
}

func (a *Assistant) cloudChat(ctx context.Context, model string, messages []ChatMessage) (string, error) {
	asked, cancel := context.WithTimeout(ctx, CloudWait)
	defer cancel()
	reply, err := a.CloudChat(asked, model, messages)
	return WithoutThinking(reply), err
}

// CloudOut reports whether AskCloud skips the cloud now: there is no cloud assistant model, or it
// is out with no cloud fallback of its preset's ready, and the account prefers no other (Preferred).
func (a *Assistant) CloudOut(ctx context.Context) bool {
	if modelnames.IsCloud(a.Preferred(ctx).ID) {
		return false
	}
	model, p := a.chosen(ctx, a.text())
	ready := func(model string) bool { return modelnames.IsCloud(model) && a.CloudChat != nil && !a.resting(model) }
	return !ready(model) && (p == nil || !ready(p.FallbackModel))
}

// Local names the Radiance model to answer with. A Radiance away model answers background work
// while nobody is here, loaded if need be, since nobody waits behind it, and none answers it while
// someone is, as Radiance's models are theirs then. Otherwise a resident chat model answers, the
// call's model first when it names one, else preferred; without one, only work a person waits on
// loads a Radiance away model.
func (a *Assistant) Local(ctx context.Context, models []Model, preferred string, waiting bool) (string, bool) {
	if own, ok := a.localPreferred(ctx, models, waiting); ok {
		chose(ctx, own.ID, own.why())
		return own.ID, true
	}
	model, away := a.usual(ctx)
	if a.loads(ctx, away) && !modelnames.IsCloud(model) && slices.ContainsFunc(models, func(m Model) bool { return m.ID == model && m.Capabilities.Chat }) {
		a.took(model, away)
		chose(ctx, model, why(ctx, away))
		return model, true
	}
	if !waiting && a.here(ctx) {
		return "", false
	}
	if !modelnames.IsCloud(model) {
		preferred = cmp.Or(model, preferred)
	}
	if open, ok := ResidentChat(models, preferred); ok {
		switch open {
		case model:
			chose(ctx, open, why(ctx, away))
		case preferred:
			chose(ctx, open, statistics.ReasonNamed)
		default:
			chose(ctx, open, statistics.ReasonOpen)
		}
		return open, true
	}
	if cold := a.cold(ctx); waiting && cold != "" && slices.ContainsFunc(models, func(m Model) bool { return m.ID == cold && m.Capabilities.Chat }) {
		chose(ctx, cold, statistics.ReasonAway)
		return cold, true
	}
	return "", false
}

// cold is the Radiance model loaded for a person who waits while no chat model is resident: the
// away model, where it is Radiance's.
func (a *Assistant) cold(ctx context.Context) string {
	if awayModel, _ := a.chosen(ctx, a.away()); !modelnames.IsCloud(awayModel) {
		return awayModel
	}
	return ""
}

// LocalVision names the Radiance chat model that reads images, where its card says it does: the Vision
// model, loaded if need be for a person or while nobody is here. Without one it is a Radiance away
// model for background work while nobody is here, and none for it while someone is; else a resident one, the call's model first; without one, only work a person
// waits on loads the call's model or a Radiance away model.
func (a *Assistant) LocalVision(ctx context.Context, models []Model, waiting bool) (string, bool) {
	if m := a.eyes(ctx, models); m.ID != "" {
		if !waiting && a.here(ctx) {
			return "", false
		}
		if waiting || m.State == "resident" || a.Unattended != nil && a.Unattended(ctx) {
			chose(ctx, m.ID, m.Why)
			return m.ID, true
		}
	}
	if own, ok := a.localPreferred(ctx, models, waiting); ok && own.Capabilities.ImageInput {
		chose(ctx, own.ID, own.why())
		return own.ID, true
	}
	want, away := a.usual(ctx)
	reads := func(id string) bool {
		return id != "" && !modelnames.IsCloud(id) && slices.ContainsFunc(models, func(m Model) bool {
			return m.ID == id && m.Capabilities.Chat && m.Capabilities.ImageInput
		})
	}
	if a.loads(ctx, away) && reads(want) {
		a.took(want, away)
		chose(ctx, want, why(ctx, away))
		return want, true
	}
	if !waiting && a.here(ctx) {
		return "", false
	}
	first := ""
	for _, m := range models {
		if m.Capabilities.Chat && m.Capabilities.ImageInput && m.State == "resident" {
			if m.ID == want {
				chose(ctx, want, why(ctx, away))
				return m.ID, true
			}
			first = cmp.Or(first, m.ID)
		}
	}
	if first != "" {
		chose(ctx, first, statistics.ReasonVision)
		return first, true
	}
	if !waiting {
		return "", false
	}
	if reads(want) {
		chose(ctx, want, why(ctx, away))
		return want, true
	}
	if cold := a.cold(ctx); reads(cold) {
		chose(ctx, cold, statistics.ReasonAway)
		return cold, true
	}
	return "", false
}

// cloudOut reports whether a cloud failure is an outage rather than a configuration error, and how
// long to rest the model: blipRest for a gateway that can't be reached, dropped or is restarting,
// else until the provider's named reset or cloudRest.
func cloudOut(err error) (time.Duration, bool) {
	status, retry, answered := 0, time.Duration(0), false
	if failed, ok := errors.AsType[*remote.Error](err); ok {
		status, retry, answered = failed.Status, failed.RetryAfter, true
	} else if failed, ok := errors.AsType[*HTTPError](err); ok {
		status, retry, answered = failed.Status, failed.RetryAfter, true
	}
	if answered {
		switch {
		case status == 502 || status == 503 || status == 504:
			return blipRest, true
		case status == 402 || status == 429 || status >= 500:
			return cmp.Or(retry, cloudRest), true
		}
		return 0, false
	}
	// A reply slower than CloudWait is a slow model rather than a blip.
	if errors.Is(err, context.DeadlineExceeded) {
		return cloudRest, true
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return blipRest, true
	}
	if _, network := errors.AsType[net.Error](err); !errors.Is(err, context.Canceled) && network {
		return blipRest, true
	}
	return 0, false
}
