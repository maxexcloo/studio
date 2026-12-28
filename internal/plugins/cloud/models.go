package cloud

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

var transientBackoff = []time.Duration{time.Second, 3 * time.Second}

// shortRetryAfter is the longest a provider may ask to be left alone for the call to wait it out.
const shortRetryAfter = 15 * time.Second

// retryTransient retries a gateway or download call on transient network/5xx/short-429 blips.
func retryTransient[T any](ctx context.Context, fn func() (T, error)) (T, error) {
	return retry(ctx, transientDelay, fn)
}

// retry calls fn again while delayOf gives its error a wait, up to once for each of transientBackoff.
func retry[T any](ctx context.Context, delayOf func(error, time.Duration) (time.Duration, bool), fn func() (T, error)) (T, error) {
	var zero T
	for attempt := 0; ; attempt++ {
		val, err := fn()
		if err == nil || attempt >= len(transientBackoff) || ctx.Err() != nil {
			return val, err
		}
		delay, ok := delayOf(err, transientBackoff[attempt])
		// A wait past the caller's own time returns what failed rather than running that time out.
		if deadline, set := ctx.Deadline(); !ok || set && time.Until(deadline) <= delay {
			return zero, err
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return zero, ctx.Err()
		case <-timer.C:
		}
	}
}

// chatDelay is transientDelay for a short reply, which a Radiance model can write instead: a limit
// that names no reset isn't asked again.
func chatDelay(err error, fallback time.Duration) (time.Duration, bool) {
	if failed, ok := errors.AsType[*remote.Error](err); ok && failed.Status == 429 && failed.RetryAfter == 0 {
		return 0, false
	}
	return transientDelay(err, fallback)
}

func transientDelay(err error, fallback time.Duration) (time.Duration, bool) {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return 0, false
	}
	if failed, ok := errors.AsType[*remote.Error](err); ok {
		if radiance.IsBillingError(failed.Status, failed.Message, failed.Detail) || radiance.ContentError(failed.Status, failed.Message) {
			return 0, false
		}
		if failed.Status == 429 && failed.RetryAfter <= shortRetryAfter {
			return max(fallback, failed.RetryAfter), true
		}
		if failed.Status >= 500 && failed.Status <= 504 {
			return max(fallback, min(failed.RetryAfter, shortRetryAfter)), true
		}
		return 0, false
	}
	return fallback, errors.Is(err, io.EOF) || radiance.Lost(err)
}

// gatewayModels keeps a gateway's models with the context length and modalities it lists.
// The first request waits for the list; later ones get the kept list at once, which refreshes in
// the background once it is a minute old.
// listWait is how long a caller waits for the gateway's first list, which goes on being read for
// whoever asks next.
var listWait = 20 * time.Second

// gatewayModels keeps a gateway's model list. One read at a time serves everyone and belongs to no
// caller, so a request that ends early, such as a closed page's, costs nobody else the cloud.
type gatewayModels struct {
	client  *remote.Client
	mu      sync.Mutex
	models  []radiance.Model
	at      time.Time
	reading *reading
}

// reading is a read of the list under way; its results are set once done is closed.
type reading struct {
	done   chan struct{}
	models []radiance.Model
	err    error
}

func (m *gatewayModels) list(ctx context.Context) ([]radiance.Model, error) {
	m.mu.Lock()
	if !m.at.IsZero() {
		defer m.mu.Unlock()
		// A failed read keeps the old list and tries again on the next request.
		if time.Since(m.at) >= time.Minute {
			m.read()
		}
		return m.models, nil
	}
	first := m.read()
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, listWait)
	defer cancel()
	select {
	case <-first.done:
		return first.models, first.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// read is the read under way, started if there is none; m.mu is held.
func (m *gatewayModels) read() *reading {
	if m.reading != nil {
		return m.reading
	}
	r := &reading{done: make(chan struct{})}
	m.reading = r
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		r.models, r.err = retryTransient(ctx, func() ([]radiance.Model, error) { return m.fetch(ctx) })
		m.mu.Lock()
		m.reading = nil
		m.mu.Unlock()
		close(r.done)
	}()
	return r
}

// cached returns the last fetched model list without triggering a network call.
func (m *gatewayModels) cached() []radiance.Model {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.models
}

// health asks the gateway for its models now, whatever list is kept.
func (m *gatewayModels) health(ctx context.Context) error {
	_, err := m.fetch(ctx)
	return err
}

func (m *gatewayModels) fetch(ctx context.Context) ([]radiance.Model, error) {
	var result struct {
		Data []struct {
			ID            string
			ContextLength int      `json:"context_length"`
			Parameters    []string `json:"supported_parameters"`
			Architecture  struct {
				InputModalities  []string `json:"input_modalities"`
				OutputModalities []string `json:"output_modalities"`
			}
		}
	}
	err := m.client.JSON(ctx, "GET", "/v1/models", nil, &result)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		return nil, err
	}
	models := make([]radiance.Model, len(result.Data))
	for i, listed := range result.Data {
		models[i].ID, models[i].MaxModelLen = listed.ID, listed.ContextLength
		models[i].Capabilities.ImageInput = slices.Contains(listed.Architecture.InputModalities, "image")
		models[i].Capabilities.Documents = slices.Contains(listed.Architecture.InputModalities, "file")
		models[i].Capabilities.Reasoning = slices.ContainsFunc(listed.Parameters, func(p string) bool {
			return p == "reasoning" || p == "reasoning_effort" || p == "include_reasoning"
		})
		models[i].Capabilities.Grammar = slices.Contains(listed.Parameters, "response_format")
		out := listed.Architecture.OutputModalities
		models[i].Capabilities.Image = slices.Contains(out, "image")
		models[i].Capabilities.Video = slices.Contains(out, "video")
		models[i].Capabilities.Embedding = slices.Equal(out, []string{"embeddings"}) && slices.Contains(listed.Architecture.InputModalities, "text")
		if len(out) == 0 {
			switch mediaKindByID(listed.ID) {
			case "image":
				models[i].Capabilities.Image = true
			case "video":
				models[i].Capabilities.Video = true
			}
		}
		models[i].Capabilities.Chat = (len(out) == 0 && !models[i].Capabilities.Image && !models[i].Capabilities.Video) ||
			slices.Equal(out, []string{"text"})
	}
	m.models, m.at = models, time.Now()
	return models, nil
}

// kind is the kind of media a listed model makes, empty for one that isn't listed.
func (m *gatewayModels) kind(id string) string {
	for _, listed := range m.cached() {
		if listed.ID == id {
			return mediaKind(listed)
		}
	}
	return ""
}

func isGrokModel(id string) bool {
	return id == radiance.CloudFamily || strings.HasPrefix(id, radiance.CloudFamily+"-")
}

// mediaKind returns "image", "video", or "" for a model returned by a cloud gateway.
func mediaKind(m radiance.Model) string {
	if matchesGrok("video", m.ID) || m.Capabilities.Video {
		return "video"
	}
	if matchesGrok("image", m.ID) || m.Capabilities.Image {
		return "image"
	}
	return ""
}

func matchesGrok(kind, model string) bool {
	prefix := radiance.CloudFamily + "-" + kind
	return model == prefix || strings.HasPrefix(model, prefix+"-")
}

var (
	imageModelPrefixes = []string{
		"dall-e", "gpt-image", "imagen", "flux", "ideogram", "recraft", "midjourney",
		"sd3", "sdxl", "stable-diffusion", "seedream", "qwen-image", "nano-banana",
		"gpt-4o-image", "hidream", "aura-flow", "playground-v",
	}
	videoModelPrefixes = []string{
		"sora", "veo", "kling", "runway", "luma", "ray-2", "minimax-video", "hailuo",
		"wan-", "wan2", "seedance", "pika", "gen-3", "gen-4", "vidu", "cogvideo",
		"hunyuan-video", "ltx-video", "mochi",
	}
)

// mediaKindByID infers "image" or "video" from well-known model ID prefixes when a gateway omits
// architecture.output_modalities (as standard OpenAI and LiteLLM /v1/models responses do).
func mediaKindByID(id string) string {
	if matchesGrok("image", id) {
		return "image"
	}
	if matchesGrok("video", id) {
		return "video"
	}
	base := strings.ToLower(strings.TrimPrefix(id, "cloud/"))
	if i := strings.LastIndex(base, "/"); i >= 0 {
		base = base[i+1:]
	}
	for _, p := range videoModelPrefixes {
		if base == p || strings.HasPrefix(base, p+"-") || strings.HasPrefix(base, p+"_") || strings.HasPrefix(base, p+".") || strings.HasPrefix(base, p) && strings.HasSuffix(p, "-") {
			return "video"
		}
	}
	for _, p := range imageModelPrefixes {
		if base == p || strings.HasPrefix(base, p+"-") || strings.HasPrefix(base, p+"_") || strings.HasPrefix(base, p+".") || strings.HasPrefix(base, p) && strings.HasSuffix(p, "-") {
			return "image"
		}
	}
	if strings.Contains(base, "-image-") || strings.HasSuffix(base, "-image") {
		// Avoid treating bare "image" or "cloud/image" chat aliases as image generators.
		if base != "image" {
			return "image"
		}
	}
	if strings.Contains(base, "-video-") || strings.HasSuffix(base, "-video") {
		if base != "video" {
			return "video"
		}
	}
	return ""
}

// cloudFamily derives the prompting-guide family key for a cloud generation model.
// Grok Imagine models keep radiance.CloudFamily ("grok-imagine"); other models take their
// normalised model family prefix (for example "dall-e", "gpt-image", "flux", "imagen", "sora").
func cloudFamily(id string) string {
	if isGrokModel(id) {
		return radiance.CloudFamily
	}
	base := strings.ToLower(strings.TrimPrefix(id, "cloud/"))
	if i := strings.LastIndex(base, "/"); i >= 0 {
		base = base[i+1:]
	}
	for _, p := range append(slices.Clone(imageModelPrefixes), videoModelPrefixes...) {
		stem := strings.TrimSuffix(p, "-")
		if base == stem || strings.HasPrefix(base, stem+"-") || strings.HasPrefix(base, stem+"_") || strings.HasPrefix(base, stem+".") {
			return stem
		}
	}
	// Strip trailing version segments (digits/dots) for generic model IDs.
	parts := strings.Split(base, "-")
	for len(parts) > 1 {
		last := parts[len(parts)-1]
		if last != "" && (unicode.IsDigit(rune(last[0])) || last == "pro" || last == "lite" || last == "fast" || last == "mini" || last == "turbo" || last == "preview") {
			parts = parts[:len(parts)-1]
			continue
		}
		break
	}
	return strings.Join(parts, "-")
}
