package radiance

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// cloudRest is how long the assistant stays on Radiance after its cloud model is out: long enough
// that an outage costs one slow ask rather than every ask, short enough to return soon after.
// A provider's limit rests until the reset it names, when it names one.
const cloudRest = 5 * time.Minute

// A blip, the gateway unreachable or restarting, is asked again once after blipWait and then rests
// only blipRest.
var blipWait = 3 * time.Second

const blipRest = 30 * time.Second

// CloudWait is how long a cloud ask may take before the cloud model counts as out: long enough
// for a slow reply, since only failures should send work to Radiance.
var CloudWait = 45 * time.Second

// Assistant chooses the chat model that writes next steps and outlines results: studio.yaml's
// assistant.model, answered by CloudChat when it names a cloud model, and assistant.fallback-model.
// Vision, assistant.vision-model, names the chat model that reads images for Recreate with AI.
type Assistant struct {
	Model    string
	Fallback string
	Vision   string
	// CloudChat answers a cloud Model through the Cloud plugin's chat gateway.
	CloudChat func(ctx context.Context, model string, messages []ChatMessage) (string, error)

	mu sync.Mutex
	// until is when each cloud model that went out may be asked again.
	until map[string]time.Time
}

// CloudModel reports whether a chat model ID names a cloud model ("cloud/…") rather than a
// Radiance one.
func CloudModel(id string) bool { return strings.HasPrefix(id, "cloud/") }

// AskCloud answers messages with the cloud assistant model. ok is false when there is none or it
// is out (it took over CloudWait, was unreachable, rate limited or failed upstream within
// cloudRest), and a Radiance model chosen by Local answers instead. Other failures, such as a
// rejected key, return.
func (a *Assistant) AskCloud(ctx context.Context, messages []ChatMessage) (reply string, ok bool, err error) {
	return a.ask(ctx, a.Model, messages)
}

// AskVision answers messages carrying images with a cloud Vision model, as AskCloud does; ok is
// false when Vision names no cloud model or the cloud is out.
func (a *Assistant) AskVision(ctx context.Context, messages []ChatMessage) (reply string, ok bool, err error) {
	return a.ask(ctx, a.Vision, messages)
}

func (a *Assistant) ask(ctx context.Context, model string, messages []ChatMessage) (reply string, ok bool, err error) {
	a.mu.Lock()
	resting := time.Now().Before(a.until[model])
	a.mu.Unlock()
	if !CloudModel(model) || resting {
		return "", false, nil
	}
	noteWriterModel(ctx, model)
	reply, err = a.cloudChat(ctx, model, messages)
	rest, out := cloudOut(err)
	if out && rest == blipRest {
		select {
		case <-ctx.Done():
		case <-time.After(blipWait):
			reply, err = a.cloudChat(ctx, model, messages)
			rest, out = cloudOut(err)
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	switch {
	case err == nil:
		if _, out := a.until[model]; out {
			delete(a.until, model)
			slog.Info("The cloud assistant model answers again", "model", model)
		}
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
// is out.
func (a *Assistant) CloudOut() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return !CloudModel(a.Model) || time.Now().Before(a.until[a.Model])
}

// Local names the Radiance model to answer with: a resident chat model, assistant.model first
// when it names one, else preferred. Without one, only work a person waits on loads Fallback.
func (a *Assistant) Local(models []Model, preferred string, waiting bool) (string, bool) {
	if !CloudModel(a.Model) {
		preferred = cmp.Or(a.Model, preferred)
	}
	if model, ok := ResidentChat(models, preferred); ok {
		return model, true
	}
	return a.Fallback, waiting && a.Fallback != ""
}

// LocalVision names the Radiance chat model that reads images for a person waiting on it: a
// resident one, Vision first when it names one, else Vision or Fallback, loaded, where its card
// says it reads images.
func (a *Assistant) LocalVision(models []Model) (string, bool) {
	first := ""
	for _, m := range models {
		if m.Capabilities.Chat && m.Capabilities.ImageInput && m.State == "resident" {
			if m.ID == a.Vision {
				return m.ID, true
			}
			first = cmp.Or(first, m.ID)
		}
	}
	if first != "" {
		return first, true
	}
	for _, id := range []string{a.Vision, a.Fallback} {
		for _, m := range models {
			if id != "" && !CloudModel(id) && m.ID == id && m.Capabilities.Chat && m.Capabilities.ImageInput {
				return id, true
			}
		}
	}
	return "", false
}

// cloudOut reports whether a cloud failure is an outage rather than a configuration error, and how
// long to rest the model: blipRest for a gateway that can't be reached or is restarting, else until
// the provider's named reset or cloudRest.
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
	var network net.Error
	if !errors.Is(err, context.Canceled) && errors.As(err, &network) {
		return blipRest, true
	}
	return 0, false
}
