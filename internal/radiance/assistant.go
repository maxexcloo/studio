package radiance

import (
	"cmp"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// cloudRest is how long the assistant stays on Radiance after its cloud model is out: long enough
// that an outage costs one slow ask rather than every ask, short enough to return soon after.
// A provider's limit rests until the reset it names, when it names one.
const cloudRest = 5 * time.Minute

// A blip (500/502/503/504, network/EOF drop or short 429) is retried up to maxBlipRetries times
// with short backoff before falling back to Radiance and resting for blipRest or cloudRest.
var blipWait = 3 * time.Second

const (
	blipRest        = 30 * time.Second
	maxBlipRetries  = 2
	shortRetryAfter = 15 * time.Second
)

// CloudWait is how long a cloud ask may take before the cloud model counts as out: long enough
// for a slow reply, since only failures should send work to Radiance.
var CloudWait = 45 * time.Second

// Assistant chooses the chat model that writes next steps and outlines results and reads images:
// studio.yaml's assistant.model while a person is here, assistant.away-model for background work
// while nobody is (Unattended), each answered by CloudChat when it names a cloud model.
type Assistant struct {
	Model string
	Away  string
	// CloudChat answers a cloud model through the Cloud plugin's chat gateway, and CloudModels
	// lists the gateway's models with whether each reads images; nil without the gateway.
	CloudChat   func(ctx context.Context, model string, messages []ChatMessage) (string, error)
	CloudModels func(ctx context.Context) ([]Model, error)
	// Unattended reports whether nothing but Dream is running or queued, so nobody is here.
	Unattended func(ctx context.Context) bool

	// awayMu guards Away, which SetAway changes while Studio runs.
	awayMu sync.RWMutex
	mu     sync.Mutex
	// until is when each cloud model that went out may be asked again.
	until map[string]time.Time
	// day and done count the background tasks the away model took on today.
	counted sync.Mutex
	day     int64
	done    int
}

// For is the chat model a call uses: Away for background work (WithBackground) while nobody is
// here, else Model. away says it is Away.
func (a *Assistant) For(ctx context.Context) (model string, away bool) {
	if awayModel := a.away(); awayModel != "" && ctx.Value(backgroundKey{}) != nil && a.Unattended != nil && a.Unattended(ctx) {
		return awayModel, true
	}
	return a.Model, false
}

// SetAway sets the away model, assistant.away-model, as an administrator saves it.
func (a *Assistant) SetAway(model string) {
	a.awayMu.Lock()
	a.Away = model
	a.awayMu.Unlock()
}

func (a *Assistant) away() string {
	a.awayMu.RLock()
	defer a.awayMu.RUnlock()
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
	if CloudModel(model) {
		status.Name = CloudModelName(model)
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

// CloudModel reports whether a chat model ID names a cloud model ("cloud/…") rather than a
// Radiance one.
func CloudModel(id string) bool { return strings.HasPrefix(id, "cloud/") }

// AskCloud answers messages with the call's model (For) when it is a cloud one. ok is false when
// it isn't or it is out (it took over CloudWait, was unreachable, rate limited or failed upstream
// within its rest), and a Radiance model chosen by Local answers instead. Other failures, such as
// a rejected key, return.
func (a *Assistant) AskCloud(ctx context.Context, messages []ChatMessage) (reply string, ok bool, err error) {
	model, away := a.For(ctx)
	return a.ask(ctx, model, away, messages)
}

// AskVision answers messages carrying images as AskCloud does, with the call's model where the
// gateway says it reads images, else, while a person is here, the first cloud model that does; ok
// is false otherwise, and LocalVision chooses a Radiance model instead.
func (a *Assistant) AskVision(ctx context.Context, messages []ChatMessage) (reply string, ok bool, err error) {
	model, away := a.For(ctx)
	if !CloudModel(model) || a.CloudModels == nil {
		return "", false, nil
	}
	listed, err := a.CloudModels(ctx)
	if err != nil {
		if _, out := cloudOut(err); out {
			return "", false, nil
		}
		return "", false, err
	}
	reads := func(m Model) bool { return m.Capabilities.ImageInput }
	if i := slices.IndexFunc(listed, func(m Model) bool { return m.ID == model }); i < 0 || !reads(listed[i]) {
		if i = slices.IndexFunc(listed, reads); away || i < 0 {
			return "", false, nil
		}
		model = listed[i].ID
	}
	return a.ask(ctx, model, away, messages)
}

// ReadsImages reports whether a person's image read (AskVision, else LocalVision) has a model to
// use: a cloud model the gateway says reads images, or a Radiance one among models.
func (a *Assistant) ReadsImages(ctx context.Context, models []Model) bool {
	if CloudModel(a.Model) && a.CloudChat != nil && a.CloudModels != nil {
		if listed, err := a.CloudModels(ctx); err == nil && slices.ContainsFunc(listed, func(m Model) bool { return m.Capabilities.ImageInput }) {
			return true
		}
	}
	_, ok := a.LocalVision(ctx, models, true)
	return ok
}

func (a *Assistant) ask(ctx context.Context, model string, away bool, messages []ChatMessage) (reply string, ok bool, err error) {
	a.mu.Lock()
	resting := time.Now().Before(a.until[model])
	a.mu.Unlock()
	if !CloudModel(model) || a.CloudChat == nil || resting {
		return "", false, nil
	}
	noteWriterModel(ctx, model)
	reply, err = a.cloudChat(ctx, model, messages)
	for attempt := 0; err != nil && ctx.Err() == nil && attempt < maxBlipRetries; attempt++ {
		wait, retry := blipRetry(err, attempt)
		if !retry {
			break
		}
		if wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return "", false, ctx.Err()
			case <-timer.C:
			}
		}
		reply, err = a.cloudChat(ctx, model, messages)
	}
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

// RetryCloudChat calls chat with the same short transient-blip retries Assistant uses, for callers
// that pick an explicit cloud model outside Assistant's own default model.
func RetryCloudChat(ctx context.Context, chat func(context.Context, string, []ChatMessage) (string, error), model string, messages []ChatMessage) (string, error) {
	reply, err := chat(ctx, model, messages)
	for attempt := 0; err != nil && ctx.Err() == nil && attempt < maxBlipRetries; attempt++ {
		wait, retry := blipRetry(err, attempt)
		if !retry {
			break
		}
		if wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return "", ctx.Err()
			case <-timer.C:
			}
		}
		reply, err = chat(ctx, model, messages)
	}
	return reply, err
}

func (a *Assistant) cloudChat(ctx context.Context, model string, messages []ChatMessage) (string, error) {
	asked, cancel := context.WithTimeout(ctx, CloudWait)
	defer cancel()
	reply, err := a.CloudChat(asked, model, messages)
	return WithoutThinking(reply), err
}

// CloudOut reports whether AskCloud skips the cloud now: there is no cloud assistant model, or it
// is out.
func (a *Assistant) CloudOut() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return !CloudModel(a.Model) || a.CloudChat == nil || time.Now().Before(a.until[a.Model])
}

// Local names the Radiance model to answer with. A Radiance away model answers background work
// while nobody is here, loaded if need be, since nobody waits behind it, and none answers it while
// someone is, as Radiance's models are theirs then. Otherwise a resident chat model answers, the
// call's model first when it names one, else preferred; without one, only work a person waits on
// loads a Radiance away model.
func (a *Assistant) Local(ctx context.Context, models []Model, preferred string, waiting bool) (string, bool) {
	model, away := a.For(ctx)
	if away && !CloudModel(model) && slices.ContainsFunc(models, func(m Model) bool { return m.ID == model && m.Capabilities.Chat }) {
		a.took(model, away)
		return model, true
	}
	if !waiting && a.here(ctx) {
		return "", false
	}
	if !CloudModel(model) {
		preferred = cmp.Or(model, preferred)
	}
	if model, ok := ResidentChat(models, preferred); ok {
		return model, true
	}
	if cold := a.cold(); waiting && cold != "" && slices.ContainsFunc(models, func(m Model) bool { return m.ID == cold && m.Capabilities.Chat }) {
		return cold, true
	}
	return "", false
}

// cold is the Radiance model loaded for a person who waits while no chat model is resident: the
// away model, where it is Radiance's.
func (a *Assistant) cold() string {
	if awayModel := a.away(); !CloudModel(awayModel) {
		return awayModel
	}
	return ""
}

// LocalVision names the Radiance chat model that reads images, where its card says it does: a
// Radiance away model for background work while nobody is here, loaded if need be, and none for it
// while someone is; else a resident one, the call's model first; without one, only work a person
// waits on loads the call's model or a Radiance away model.
func (a *Assistant) LocalVision(ctx context.Context, models []Model, waiting bool) (string, bool) {
	want, away := a.For(ctx)
	reads := func(id string) bool {
		return id != "" && !CloudModel(id) && slices.ContainsFunc(models, func(m Model) bool {
			return m.ID == id && m.Capabilities.Chat && m.Capabilities.ImageInput
		})
	}
	if away && reads(want) {
		a.took(want, away)
		return want, true
	}
	if !waiting && a.here(ctx) {
		return "", false
	}
	first := ""
	for _, m := range models {
		if m.Capabilities.Chat && m.Capabilities.ImageInput && m.State == "resident" {
			if m.ID == want {
				return m.ID, true
			}
			first = cmp.Or(first, m.ID)
		}
	}
	if first != "" {
		return first, true
	}
	if !waiting {
		return "", false
	}
	for _, id := range []string{want, a.cold()} {
		if reads(id) {
			return id, true
		}
	}
	return "", false
}

// blipRetry reports whether a cloud error is a transient blip worth retrying immediately, and how
// long to wait before the next attempt: 500/502/503/504, network/EOF drops, and short 429s.
func blipRetry(err error, attempt int) (time.Duration, bool) {
	backoff := time.Duration(attempt+1) * blipWait
	if status, ok := errors.AsType[*remote.Error](err); ok {
		if IsBillingError(status.Status, status.Message, status.Detail) {
			return 0, false
		}
		switch {
		case status.Status == 500 || status.Status == 502 || status.Status == 503 || status.Status == 504:
			return max(backoff, min(status.RetryAfter, shortRetryAfter)), true
		case status.Status == 429 && status.RetryAfter > 0 && status.RetryAfter <= shortRetryAfter:
			return status.RetryAfter, true
		}
		return 0, false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return backoff, true
	}
	if _, network := errors.AsType[net.Error](err); network && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
		return backoff, true
	}
	return 0, false
}

// cloudOut reports whether a cloud failure is an outage rather than a configuration error, and how
// long to rest the model: blipRest for a gateway that can't be reached, dropped or is restarting,
// else until the provider's named reset or cloudRest.
func cloudOut(err error) (time.Duration, bool) {
	if status, ok := errors.AsType[*remote.Error](err); ok {
		switch {
		case status.Status == 502 || status.Status == 503 || status.Status == 504:
			return blipRest, true
		case status.Status == 402 || status.Status == 429 || status.Status >= 500:
			return cmp.Or(status.RetryAfter, cloudRest), true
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
