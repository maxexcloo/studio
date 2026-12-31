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

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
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
	gateway.Samples = asking.Recording(samples)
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
		if !asking.MayUncensor(ctx) || asking.FallsBack(ctx, model) || models.NamedUncensored(model) {
			return ""
		}
		all, err := listModels(ctx)
		if i := slices.IndexFunc(all, func(m radiance.Model) bool { return m.ID == model+"-uncensored" }); err == nil && i >= 0 {
			return all[i].ID
		}
		return ""
	}
	taken := &efforts{}
	converse := func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
		ctx, done := asking.Asking(ctx, model)
		defer done()
		send := func(ctx context.Context, target string) (radiance.ChatMessage, error) {
			if delta != nil {
				return asking.Ask(ctx, gateway, resolve(ctx, target), messages, tools, delta)
			}
			return retryTransient(ctx, func() (radiance.ChatMessage, error) {
				reply, err := asking.Ask(ctx, gateway, resolve(ctx, target), messages, tools, nil)
				return reply, thought(ctx, reply.Reasoned || reply.Content == "", err)
			})
		}
		once := func(ctx context.Context, target string) (radiance.ChatMessage, error) {
			effort := asking.ReasoningEffort(ctx)
			if effort == "" {
				return send(ctx, target)
			}
			return atEffort(taken, target, effort, mayRefuseEffort, func(effort string) (radiance.ChatMessage, error) {
				return send(asking.WithReasoningEffort(ctx, effort), target)
			})
		}
		run := func(target string) (radiance.ChatMessage, error) {
			if delta != nil {
				return once(ctx, target)
			}
			return asking.Whole(ctx, target, func(ctx context.Context) (radiance.ChatMessage, error) { return once(ctx, target) })
		}
		reply, err := run(model)
		// A streamed reply has been shown as it came, so only one nobody watched retries.
		if delta == nil && !namesEffort(err) && asking.Declined(reply.Content, err) {
			if other := uncensored(ctx, model); other != "" {
				slog.Info("A refused request retries on the uncensored model", "model", model, "job", asking.Job(ctx))
				asking.NoteRefused(ctx, other)
				return run(other)
			}
		}
		return reply, err
	}
	asked := ask(client, listed, samples, taken)
	chat := func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
		ctx, done := asking.Asking(ctx, model)
		defer done()
		reply, err := asked(ctx, model, messages)
		if asking.Declined(reply, err) || refusesContent(err) {
			if other := uncensored(ctx, model); other != "" {
				slog.Info("A refused request retries on the uncensored model", "model", model, "job", asking.Job(ctx))
				asking.NoteRefused(ctx, other)
				reply, err = asked(ctx, other, messages)
			}
		}
		if refusesContent(err) {
			err = fmt.Errorf("%w: %w", radiance.ErrRefused, err)
		}
		return reply, err
	}
	shared := &plugin.Cloud{Chat: chat, Converse: converse, Models: listModels, Instead: taken.of, Gateway: gateway, Embedders: embedders}
	metrics, err := g.metrics()
	if err != nil {
		return nil, nil, err
	}
	if metrics != nil {
		shared.Traffic = metrics.read
	}
	return shared, listed.health, nil
}

// efforts are the reasoning efforts each cloud model has refused since Studio started, with what it is asked at
// instead.
type efforts struct{ instead sync.Map }

// of is what each thinking level model has refused is asked at in its place, "" for the model's own.
func (e *efforts) of(model string) map[string]string {
	out := map[string]string{}
	for _, level := range settings.Thinkings {
		if other, ok := e.instead.Load(model + " " + strings.Replace(level, "off", "none", 1)); ok && level != "" {
			out[level] = other.(string)
		}
	}
	return out
}

// atEffort sends a request to model at an effort, or at what it was found to take in its place. One it refuses is
// sent again at each of insteadOf in turn, until one isn't, which is remembered. A refusal that doesn't name the
// effort may be about anything, so another level isn't tried for it, but for one asked not to think.
func atEffort[T any](taken *efforts, model, effort string, refused func(error) bool, send func(effort string) (T, error)) (T, error) {
	key := model + " " + effort
	if other, known := taken.instead.Load(key); known {
		return send(other.(string))
	}
	reply, err := send(effort)
	for _, other := range insteadOf(effort) {
		if effort == "" || !refused(err) {
			break
		}
		if errors.Is(err, errThought) {
			// It is known by now, whatever becomes of the next.
			taken.instead.Store(model+" none", "low")
		}
		if other != "" && effort != "none" && !namesEffort(err) {
			continue
		}
		if reply, err = send(other); err == nil {
			slog.Info("A cloud model doesn't take a reasoning effort", "model", model, "effort", effort, "instead", other)
			taken.instead.Store(key, other)
		}
	}
	return reply, err
}

// insteadOf is what a model that refuses an effort is asked at: each level below it that thinks, the hardest first,
// or low for none, the least there is; and last no effort at all, as the model then thinks at its own, which may be
// its most.
func insteadOf(effort string) []string {
	below := []string{}
	for _, level := range settings.Thinkings[:max(0, slices.Index(settings.Thinkings, effort))] {
		if !slices.Contains([]string{"", "off", "minimal"}, level) {
			below = append(below, level)
		}
	}
	slices.Reverse(below)
	if effort == "none" || effort == "minimal" {
		below = append(below, "low")
	}
	return append(below, "")
}

var (
	// effortWords match a refusal that names the reasoning effort, or the word for none.
	effortWords = regexp.MustCompile(`(?i)reasoning|thinking|effort|["'\x60]none["'\x60]`)
	// policyWords match one that is about what was asked, whatever else it says.
	policyWords = regexp.MustCompile(`(?i)policy|policies|safety|moderat|filter|flagged`)
)

// errThought is a reply asked for without thinking that was cut short with thinking in it, as its model can't turn
// that off and its gateway didn't say so.
var errThought = fmt.Errorf("%w by thinking", asking.ErrCutShort)

// thought is err, or errThought where that is what became of the reply asked for with ctx. A reply without a word
// thought too, whether its gateway shows that or not.
func thought(ctx context.Context, reasoned bool, err error) error {
	if asking.ReasoningEffort(ctx) == "none" && errors.Is(err, asking.ErrCutShort) && reasoned {
		return errThought
	}
	return err
}

// namesEffort reports whether a request was refused for the effort it asks for, which is never the model declining
// what was asked, though it may speak of "reasoning content".
func namesEffort(err error) bool {
	if errors.Is(err, errThought) {
		return true
	}
	status, message := http.StatusBadRequest, ""
	if e, ok := errors.AsType[*remote.Error](err); ok {
		status, message = e.Status, e.Message
	} else if e, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status, message = e.Status, e.Message
	} else if e, ok := errors.AsType[*radiance.StreamError](err); ok {
		message = e.Message
	}
	return (status == http.StatusBadRequest || status == http.StatusUnprocessableEntity) && effortWords.MatchString(message) && !policyWords.MatchString(message)
}

// otherFault matches a refusal of something a request without an effort would meet too.
var otherFault = regexp.MustCompile(`(?i)length|too long|tokens|temperature|top_p`)

// mayRefuseEffort is namesEffort, or a refusal that names nothing, as "Invalid request" and "Provider returned
// error", which the effort could have caused.
func mayRefuseEffort(err error) bool {
	if namesEffort(err) {
		return true
	}
	e, ok := errors.AsType[*radiance.HTTPError](err)
	return ok && (e.Status == http.StatusBadRequest || e.Status == http.StatusUnprocessableEntity) &&
		!otherFault.MatchString(e.Message) && !radiance.ContentError(e.Status, e.Message)
}

// refusesContent reports whether the gateway refused a whole reply's request for what it asks for.
func refusesContent(err error) bool {
	failed, ok := errors.AsType[*remote.Error](err)
	return ok && !namesEffort(err) && radiance.ContentError(failed.Status, failed.Message)
}

func ask(client *remote.Client, listed *gatewayModels, samples *statistics.Store, taken *efforts) func(context.Context, string, []radiance.ChatMessage) (string, error) {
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
		ctx = asking.Fit(ctx, fitted)
		ctx, messages = asking.Prepared(ctx, modelnames.CloudID(model), messages)
		// Studio asks the cloud only for short structured replies, which need no reasoning first unless
		// a preset asks for it.
		effort := cmp.Or(asking.ReasoningEffort(ctx), "none")
		request := map[string]any{"model": target, "messages": radiance.Wire(messages)}
		if format := asking.ReplyFormat(ctx); format != nil {
			request["response_format"] = format
		}
		if t := asking.Temperature(ctx); t != nil {
			request["temperature"] = *t
		}
		if p := asking.TopP(ctx); p != nil {
			request["top_p"] = *p
		}
		send := func(ctx context.Context, effort string) (string, error) {
			request["reasoning_effort"] = effort
			if effort == "" {
				delete(request, "reasoning_effort")
			}
			// The cap leaves room for the thinking really asked for. A job without one leaves its reply to the
			// provider, whose own may be short, until that has cut it.
			ctx = asking.WithReasoningEffort(ctx, effort)
			if tokens := asking.Room(ctx, asking.MaxTokens(ctx)); tokens > 0 {
				request["max_tokens"] = tokens
			}
			body, err := json.Marshal(request)
			if err != nil {
				return "", err
			}
			return retry(ctx, chatDelay, func() (string, error) { return post(ctx, client, samples, model, body) })
		}
		return asking.Whole(ctx, model, func(ctx context.Context) (string, error) {
			return atEffort(taken, model, effort, namesEffort, func(effort string) (string, error) { return send(ctx, effort) })
		})
	}
}

// post asks the gateway for a whole reply and records how it ran. One its provider's filter stopped is
// radiance.ErrRefused, and one that ended unfinished asking.ErrCutShort with as much as there is.
func post(ctx context.Context, client *remote.Client, samples *statistics.Store, model string, body []byte) (string, error) {
	var reply struct {
		Choices []struct {
			Message struct {
				Content string
				// Gateways show a reply's thinking by either name, or only count it.
				ReasoningContent string `json:"reasoning_content"`
				Reasoning        string
			}
			Finish string `json:"finish_reason"`
		}
		Usage radiance.Usage
	}
	start := time.Now()
	err := client.JSON(ctx, "POST", "/v1/chat/completions", body, &reply)
	finish := ""
	if len(reply.Choices) > 0 {
		finish = reply.Choices[0].Finish
	}
	if err == nil && (finish == "content_filter" || finish == "sensitive") {
		err = radiance.ErrRefused
	}
	asking.Record(ctx, samples, statistics.ModelSample{Model: modelnames.CloudID(model), Provider: provenance.ProviderCloud, Kind: asking.Job(ctx), Duration: time.Since(start),
		PromptTokens: reply.Usage.PromptTokens, OutputTokens: reply.Usage.CompletionTokens, CachedTokens: reply.Usage.Cached(), Succeeded: err == nil})
	if err != nil {
		return "", err
	}
	if len(reply.Choices) == 0 {
		return "", errors.New("The cloud chat gateway returned no reply")
	}
	message := reply.Choices[0].Message
	if radiance.Unfinished(finish, message.Content) {
		said := radiance.WithoutThinking(message.Content)
		reasoned := said == "" || said != strings.TrimSpace(message.Content) || message.ReasoningContent+message.Reasoning != "" || reply.Usage.Output.ReasoningTokens > 0
		err = thought(ctx, reasoned, asking.ErrCutShort)
	}
	return message.Content, err
}
