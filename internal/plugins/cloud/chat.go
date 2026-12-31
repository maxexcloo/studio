package cloud

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// chatGateway is the OpenAI-compatible gateway serving the cloud chat models models.text,
// models.background-text and Chat conversations may name and the embedding models models.embedding may.
// Gateways that list cloud/ aliases (such as Bifrost) use those aliases; standard OpenAI-compatible
// gateways without cloud/ aliases have their chat and embedding models exposed under cloud/<id>.
type chatGateway struct {
	URL    string `yaml:"url" doc:"OpenAI-compatible gateway for cloud text and embeddings." example:"https://text-gateway.example.org" app:"true" required:"true"`
	KeyEnv string `yaml:"api-key-env" doc:"Environment variable holding the text gateway API key." example:"STUDIO_CLOUD_CHAT_API_KEY"`
	// Metrics are Bifrost's, for Administration › Performance.
	MetricsURL      string `yaml:"metrics-url" doc:"Bifrost Prometheus metrics URL for Performance stats." example:"https://text-gateway.example.org/metrics"`
	MetricsTokenEnv string `yaml:"metrics-token-env" doc:"Environment variable holding the metrics bearer token." example:"STUDIO_CLOUD_CHAT_METRICS_TOKEN"`
	MetricsHeader   string `yaml:"metrics-header" doc:"Custom header name for the metrics token." example:"X-Metrics-Key"`
}

// upstreamModel resolves Studio's cloud/<id> model name back to the model ID the gateway listed:
// cloud/ aliases stay as written on gateways that list them, while standard gateways receive the
// unprefixed upstream model ID.
func upstreamModel(all []radiance.Model, model string) string {
	for _, m := range all {
		if m.ID == model {
			return model
		}
	}
	if trimmed, ok := strings.CutPrefix(model, "cloud/"); ok {
		for _, m := range all {
			if m.ID == trimmed {
				return trimmed
			}
		}
	}
	return modelnames.GatewayID(model)
}

// cloud returns how Studio writes and chats through the gateway, plus its health check.
func (g chatGateway) cloud(samples *statistics.Store) (*plugin.Cloud, func(context.Context) error, error) {
	if _, err := remote.New(g.URL, "", 90*time.Second); err != nil {
		return nil, nil, fmt.Errorf("chat.url: %w", err)
	}
	key, err := plugin.Env("chat.api-key-env", g.KeyEnv)
	if err != nil {
		return nil, nil, err
	}
	client, err := remote.New(g.URL, key, 90*time.Second)
	if err != nil {
		return nil, nil, fmt.Errorf("chat.url: %w", err)
	}
	listed := &gatewayModels{client: client}
	listModels := func(ctx context.Context) ([]radiance.Model, error) {
		all, err := listed.list(ctx)
		if err != nil {
			return nil, err
		}
		hasPrefixed := slices.ContainsFunc(all, func(m radiance.Model) bool {
			return modelnames.IsCloud(m.ID)
		})
		chat := []radiance.Model{}
		for _, m := range all {
			if !m.Capabilities.Chat {
				continue
			}
			if hasPrefixed {
				// The gateway also lists the providers behind its cloud/ aliases, and Radiance's own models.
				if !modelnames.IsCloud(m.ID) {
					continue
				}
			} else {
				if m.Capabilities.Embedding || mediaKind(m) != "" {
					continue
				}
				m.ID = modelnames.CloudID(m.ID)
			}
			// The gateway passes tools and a reasoning effort on, whatever it lists for an alias.
			m.Capabilities.Tools, m.Capabilities.Reasoning = true, true
			chat = append(chat, m)
		}
		slices.SortFunc(chat, func(a, b radiance.Model) int { return strings.Compare(a.ID, b.ID) })
		return chat, nil
	}
	embedders := func(ctx context.Context) ([]radiance.Model, error) {
		all, err := listed.list(ctx)
		if err != nil {
			return nil, err
		}
		hasPrefixed := slices.ContainsFunc(all, func(m radiance.Model) bool {
			return modelnames.IsCloud(m.ID)
		})
		out := []radiance.Model{}
		for _, m := range all {
			if !m.Capabilities.Embedding || !m.Capabilities.ImageInput {
				continue
			}
			if hasPrefixed && !modelnames.IsCloud(m.ID) {
				continue
			}
			m.ID = modelnames.CloudID(m.ID)
			out = append(out, m)
		}
		return out, nil
	}
	resolve := func(ctx context.Context, model string) string {
		all := listed.cached()
		if len(all) == 0 {
			all, _ = listed.list(ctx)
		}
		return upstreamModel(all, model)
	}
	// The gateway streams chat completions as Radiance does.
	gateway := radiance.NewGateway(g.URL, key)
	gateway.Samples = samples
	gateway.ResolveModel = func(model string) string {
		if all := listed.cached(); len(all) > 0 {
			return upstreamModel(all, model)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return resolve(ctx, model)
	}
	// uncensored is the uncensored version of a censored model, which a refused request may retry
	// on once; "" when ctx doesn't allow it, a preset has its own fallback or the gateway has none.
	uncensored := func(ctx context.Context, model string) string {
		if !radiance.MayUncensor(ctx) || radiance.FallsBack(ctx, model) || models.NamedUncensored(model) {
			return ""
		}
		all, err := listModels(ctx)
		if i := slices.IndexFunc(all, func(m radiance.Model) bool { return m.ID == model+"-uncensored" }); err == nil && i >= 0 {
			return all[i].ID
		}
		return ""
	}
	// refused holds the efforts a model wouldn't take, by its name and the effort.
	var refused sync.Map
	converse := func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
		ctx, done := radiance.Asking(ctx, model)
		defer done()
		send := func(ctx context.Context, target string) (radiance.ChatMessage, error) {
			if delta != nil {
				return gateway.Chat(ctx, resolve(ctx, target), messages, tools, delta)
			}
			return retryTransient(ctx, func() (radiance.ChatMessage, error) {
				return gateway.Chat(ctx, resolve(ctx, target), messages, tools, nil)
			})
		}
		run := func(target string) (radiance.ChatMessage, error) {
			effort := radiance.ReasoningEffort(ctx)
			if effort == "" {
				return send(ctx, target)
			}
			unset := radiance.WithReasoningEffort(ctx, "")
			key := target + " " + effort
			if _, known := refused.Load(key); known {
				return send(unset, target)
			}
			reply, err := send(ctx, target)
			if !mayRefuseEffort(err) {
				return reply, err
			}
			// The model answers at its own effort instead.
			if reply, err = send(unset, target); err == nil {
				slog.Info("A cloud model refuses a reasoning effort", "model", target, "effort", effort)
				refused.Store(key, true)
			}
			return reply, err
		}
		reply, err := run(model)
		// A streamed reply has been shown as it came, so only one nobody watched retries.
		if delta == nil && radiance.Declined(reply.Content, err) {
			if other := uncensored(ctx, model); other != "" {
				slog.Info("A refused request retries on the uncensored model", "model", model, "job", radiance.Job(ctx))
				radiance.NoteRefused(ctx, other)
				return run(other)
			}
		}
		return reply, err
	}
	asked := ask(client, listed, samples)
	chat := func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
		ctx, done := radiance.Asking(ctx, model)
		defer done()
		reply, err := asked(ctx, model, messages)
		failed, ok := errors.AsType[*remote.Error](err)
		if radiance.Declined(reply, err) || ok && radiance.ContentError(failed.Status, failed.Message) {
			if other := uncensored(ctx, model); other != "" {
				slog.Info("A refused request retries on the uncensored model", "model", model, "job", radiance.Job(ctx))
				radiance.NoteRefused(ctx, other)
				reply, err = asked(ctx, other, messages)
				failed, ok = errors.AsType[*remote.Error](err)
			}
		}
		if ok && radiance.ContentError(failed.Status, failed.Message) {
			err = fmt.Errorf("%w: %w", radiance.ErrRefused, err)
		}
		return reply, err
	}
	shared := &plugin.Cloud{Chat: chat, Converse: converse, Models: listModels, Gateway: gateway, Embedders: embedders}
	metrics, err := g.metrics()
	if err != nil {
		return nil, nil, err
	}
	if metrics != nil {
		shared.Traffic = metrics.read
	}
	return shared, listed.health, nil
}

// effortWords match a refusal that names the reasoning effort.
var effortWords = regexp.MustCompile(`(?i)reasoning|thinking|effort`)

// mayRefuseEffort reports whether a chat request failed in a way its reasoning effort could have
// caused, before any of the reply came.
func mayRefuseEffort(err error) bool {
	if e, ok := errors.AsType[*radiance.HTTPError](err); ok {
		return (e.Status == http.StatusBadRequest || e.Status == http.StatusUnprocessableEntity) && !radiance.ContentError(e.Status, e.Message)
	}
	e, ok := errors.AsType[*radiance.StreamError](err)
	return ok && effortWords.MatchString(e.Message)
}

func ask(client *remote.Client, listed *gatewayModels, samples *statistics.Store) func(context.Context, string, []radiance.ChatMessage) (string, error) {
	return func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
		all, _ := listed.list(ctx)
		target := upstreamModel(all, model)
		fitted := radiance.Model{ID: model}
		for _, m := range all {
			if m.ID == target {
				fitted = m
				fitted.ID = model
				break
			}
		}
		ctx = radiance.Fit(ctx, fitted)
		ctx, messages = radiance.Prepared(ctx, modelnames.CloudID(model), messages)
		// Studio asks the cloud only for short structured replies, which need no reasoning first unless
		// a preset asks for it.
		effort := cmp.Or(radiance.ReasoningEffort(ctx), "none")
		request := map[string]any{"model": target, "messages": radiance.Wire(messages), "reasoning_effort": effort}
		if format := radiance.ReplyFormat(ctx); format != nil {
			request["response_format"] = format
		}
		if tokens := radiance.MaxTokens(ctx); tokens > 0 {
			request["max_tokens"] = tokens
		}
		if t := radiance.Temperature(ctx); t != nil {
			request["temperature"] = *t
		}
		if p := radiance.TopP(ctx); p != nil {
			request["top_p"] = *p
		}
		send := func() (string, error) {
			body, err := json.Marshal(request)
			if err != nil {
				return "", err
			}
			return retry(ctx, chatDelay, func() (string, error) { return post(ctx, client, samples, model, body) })
		}
		reply, err := send()
		// A model that won't take the effort a preset asks for answers without reasoning instead.
		if failed, ok := errors.AsType[*remote.Error](err); ok && effort != "none" && effortWords.MatchString(failed.Message) &&
			(failed.Status == http.StatusBadRequest || failed.Status == http.StatusUnprocessableEntity) {
			request["reasoning_effort"] = "none"
			return send()
		}
		return reply, err
	}
}

// post asks the gateway for a whole reply and records how it ran.
func post(ctx context.Context, client *remote.Client, samples *statistics.Store, model string, body []byte) (string, error) {
	var reply struct {
		Choices []struct{ Message struct{ Content string } }
		Usage   radiance.Usage
	}
	start := time.Now()
	err := client.JSON(ctx, "POST", "/v1/chat/completions", body, &reply)
	radiance.Record(ctx, samples, statistics.ModelSample{Model: modelnames.CloudID(model), Provider: provenance.ProviderCloud, Kind: radiance.Job(ctx), Duration: time.Since(start),
		PromptTokens: reply.Usage.PromptTokens, OutputTokens: reply.Usage.CompletionTokens, CachedTokens: reply.Usage.Cached(), Succeeded: err == nil})
	if err != nil {
		return "", err
	}
	if len(reply.Choices) == 0 {
		return "", errors.New("The cloud chat gateway returned no reply")
	}
	return reply.Choices[0].Message.Content, nil
}
