package radiance

import (
	"bufio"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/wording"
)

type ChatFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type ChatCall struct {
	ID       string       `json:"id"`
	Type     string       `json:"type"`
	Function ChatFunction `json:"function"`
}

type ChatMessage struct {
	Role       string     `json:"role"`
	Content    string     `json:"content,omitempty"`
	Calls      []ChatCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	// Images are image URLs (a data URL works) sent after the text, for a model that reads images.
	Images []string `json:"-"`
	// Files are PDFs and text files sent after the images, for a model that reads documents.
	Files []File `json:"-"`
	// CutShort says a reply ended before it was finished (Unfinished), and Reasoned that its model thought first.
	CutShort, Reasoned bool `json:"-"`
	// OutputTokens is the reply's length in tokens, reasoning included, when the server reports it.
	OutputTokens int `json:"-"`
}

type ChatTool struct {
	Type     string         `json:"type"`
	Function ToolDefinition `json:"function"`
}

type ToolDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

// File is a document a chat message carries.
type File struct {
	Name, MIME string
	Data       []byte
}

// Wire is messages as an OpenAI-compatible request sends them: a message with images or files as
// content parts, its text first.
func Wire(messages []ChatMessage) []any {
	wire := make([]any, len(messages))
	for i, m := range messages {
		wire[i] = m
		if len(m.Images) > 0 || len(m.Files) > 0 {
			parts := []map[string]any{{"type": "text", "text": m.Content}}
			for _, image := range m.Images {
				parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": image}})
			}
			for _, f := range m.Files {
				parts = append(parts, map[string]any{"type": "file", "file": map[string]string{"filename": f.Name,
					"file_data": "data:" + f.MIME + ";base64," + base64.StdEncoding.EncodeToString(f.Data)}})
			}
			wire[i] = map[string]any{"role": m.Role, "content": parts}
		}
	}
	return wire
}

// Chat answers messages with model, streaming the reply's text to delta. A reply nobody reads as it
// comes (a nil delta) is asked for again once when its model made way for another, or it was cut short (Whole).
func (c *Client) Chat(ctx context.Context, model string, messages []ChatMessage, tools []ChatTool, delta func(string)) (ChatMessage, error) {
	ctx, done := c.asking(ctx, model)
	defer done()
	ask := func(ctx context.Context) (ChatMessage, error) {
		return stepped(ctx, c, model, func(ctx context.Context) (ChatMessage, error) {
			return c.chat(ctx, model, messages, tools, delta)
		})
	}
	if delta != nil {
		return ask(ctx)
	}
	unwatched := func(ctx context.Context) (ChatMessage, error) {
		reply, err := ask(ctx)
		if resends(ctx, model, err) {
			reply, err = ask(ctx)
		}
		return reply, cutShort(reply, err)
	}
	// Whoever asks a gateway sees first whether its model only thought, and asks for the whole reply itself.
	if c.upstream != "" {
		return unwatched(ctx)
	}
	return Whole(ctx, model, unwatched)
}

// asking starts or joins ctx's call. The gateway is asked by a model's own name there, so whoever
// asks it says why (Asking).
func (c *Client) asking(ctx context.Context, model string) (context.Context, func()) {
	if c.upstream != "" {
		return WithCall(ctx)
	}
	return Asking(ctx, model)
}

// known is model as Studio names it: a gateway is asked by the model's own name there.
func (c *Client) known(model string) string {
	if c.upstream != "" {
		return modelnames.CloudID(model)
	}
	return model
}

func (c *Client) chat(ctx context.Context, model string, messages []ChatMessage, tools []ChatTool, delta func(string)) (ChatMessage, error) {
	noteWriterModel(ctx, model)
	asked, done := model, func() {}
	if c.text == nil {
		var err error
		if asked, done, err = c.turn(ctx, model); err != nil {
			return ChatMessage{}, err
		}
	}
	defer done()
	ctx, messages = Prepared(ctx, c.known(model), messages)
	limit := Room(ctx, cmp.Or(MaxTokens(ctx), usualRoom+thinkingRoom[ReasoningEffort(ctx)]))
	if limit == uncapped {
		limit = 0
	}
	payload, err := json.Marshal(struct {
		Model       string          `json:"model"`
		Messages    []any           `json:"messages"`
		Tools       []ChatTool      `json:"tools,omitempty"`
		Stream      bool            `json:"stream"`
		Options     map[string]bool `json:"stream_options"`
		Max         int             `json:"max_completion_tokens,omitempty"`
		Temperature *float64        `json:"temperature,omitempty"`
		TopP        *float64        `json:"top_p,omitempty"`
		Effort      string          `json:"reasoning_effort,omitempty"`
		Format      any             `json:"response_format,omitempty"`
		Priority    int             `json:"priority,omitempty"`
	}{asked, Wire(messages), tools, true, map[string]bool{"include_usage": true}, limit, Temperature(ctx), TopP(ctx), ReasoningEffort(ctx), ReplyFormat(ctx), priority(ctx)})
	if err != nil {
		return ChatMessage{}, err
	}
	return c.stream(ctx, model, payload, delta)
}

// Usage is the tokens an OpenAI-compatible reply reports.
type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	Details          struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	Output struct {
		ReasoningTokens int `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
	// CacheReadTokens is where some providers report the prompt tokens their cache held instead.
	CacheReadTokens int `json:"cache_read_input_tokens"`
}

// Cached is the prompt tokens the provider's prefix cache held.
func (u Usage) Cached() int {
	return max(u.Details.CachedTokens, u.CacheReadTokens)
}

type backgroundKey struct{}

// WithBackground marks a call's work as background, below what people wait for.
func WithBackground(ctx context.Context) context.Context {
	return context.WithValue(ctx, backgroundKey{}, true)
}

// InBackground reports whether ctx is background work (WithBackground) that nobody waits on.
func InBackground(ctx context.Context) bool { return ctx.Value(backgroundKey{}) != nil }

// priority is a chat call's place in Radiance's queue: background work below what people wait for.
func priority(ctx context.Context) int {
	if ctx.Value(backgroundKey{}) != nil {
		return -1
	}
	return 0
}

// InputTokens counts the tokens a chat request's prompt takes on model, rendered as Radiance
// renders it for a reply. Radiance answers only once the model is open, loading it first, so the
// count waits as long as ctx allows.
func (c *Client) InputTokens(ctx context.Context, model string, messages []ChatMessage, tools []ChatTool) (int, error) {
	payload, err := json.Marshal(struct {
		Model    string     `json:"model"`
		Messages []any      `json:"messages"`
		Tools    []ChatTool `json:"tools,omitempty"`
	}{model, Wire(messages), tools})
	if err != nil {
		return 0, err
	}
	var counted struct {
		InputTokens int `json:"input_tokens"`
	}
	target := c
	if c.text != nil {
		target = c.text
	}
	err = target.json(context.WithValue(ctx, patientKey{}, true), http.MethodPost, "/v1/chat/completions/input_tokens", payload, &counted)
	return counted.InputTokens, err
}

// WithLoading has chat calls made with ctx call loading, once per call, with the model Radiance
// reports it is loading for them.
func WithLoading(ctx context.Context, loading func(model string)) context.Context {
	return context.WithValue(ctx, loadingKey{}, loading)
}

// Loading returns the hook WithLoading set on ctx, or nil.
func Loading(ctx context.Context) func(model string) {
	loading, _ := ctx.Value(loadingKey{}).(func(string))
	return loading
}

type loadingKey struct{}

// WithThinking has chat calls made with ctx pass the reasoning a model streams before its reply to
// thinking, piece by piece.
func WithThinking(ctx context.Context, thinking func(text string)) context.Context {
	return context.WithValue(ctx, thinkingKey{}, thinking)
}

type thinkingKey struct{}

// WithCalling has chat calls made with ctx pass each tool call to calling as its arguments stream,
// so far as they have come.
func WithCalling(ctx context.Context, calling func(ChatCall)) context.Context {
	return context.WithValue(ctx, callingKey{}, calling)
}

type callingKey struct{}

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

var (
	thinkBlock = regexp.MustCompile(`(?is)<think>.*?</think>`)
	// An orphan </think> closes a block the chat template opened; an unclosed <think> runs to the end.
	thinkEdge = regexp.MustCompile(`(?is)^.*?</think>|<think>.*$`)
	codeFence = regexp.MustCompile("(?is)```(?:json)?\\s*\\n?(.*?)```")
)

// WithoutThinking is a chat reply without the reasoning a model writes in <think> blocks.
func WithoutThinking(reply string) string {
	return strings.TrimSpace(thinkEdge.ReplaceAllString(thinkBlock.ReplaceAllString(reply, ""), ""))
}

// ReplyJSON reads the JSON object in a chat reply, stripping <think> blocks, Markdown fences and
// surrounding prose cleanly.
func ReplyJSON(reply string, target any) error {
	text := WithoutThinking(reply)
	var lastErr error
	for _, match := range codeFence.FindAllStringSubmatch(text, -1) {
		if err := extractJSONObject(match[1], target); err == nil {
			return nil
		} else if !errors.Is(err, errNoJSONObject) {
			lastErr = err
		}
	}
	if err := extractJSONObject(text, target); err == nil {
		return nil
	} else if !errors.Is(err, errNoJSONObject) || lastErr == nil {
		lastErr = err
	}
	return lastErr
}

var errNoJSONObject = errors.New("the reply holds no JSON object")

// extractJSONObject decodes the first balanced JSON object in text into target, skipping stray
// braces in surrounding prose.
func extractJSONObject(text string, target any) error {
	var lastErr error
	for offset := 0; offset < len(text); {
		rel := strings.IndexByte(text[offset:], '{')
		if rel < 0 {
			break
		}
		pos := offset + rel
		var raw json.RawMessage
		if err := json.NewDecoder(strings.NewReader(text[pos:])).Decode(&raw); err == nil && len(raw) > 0 && raw[0] == '{' {
			if err := json.Unmarshal(raw, target); err == nil {
				return nil
			} else {
				lastErr = err
			}
		} else if err != nil {
			lastErr = err
		}
		offset = pos + 1
	}
	if lastErr != nil {
		return lastErr
	}
	return errNoJSONObject
}

// ErrEnded is a streamed reply that ended before it finished: the connection broke, Radiance went
// silent or the stream closed without a finish reason.
var ErrEnded = errors.New("Radiance ended the reply early")

// StreamError is the error event a streamed reply ended with, such as a model that took too long
// to load.
type StreamError struct{ Message, Code, Upstream string }

func (e *StreamError) Error() string {
	if e.Upstream == "" {
		return cmp.Or(loadFailures[e.Code], e.Message)
	}
	return e.Message
}

// leaving opens Radiance's words for a reply it ends because its model stops or leaves the graphics
// card, once it has let the reply run for its drain time. Its code, server_overloaded, also names a
// full queue, so only the words tell the two apart.
const leaving = "this model is stopping or leaving its cards"

// MadeWayReason is what a person sees of a reply MadeWay reports.
const MadeWayReason = "Another model took over — try again"

// MadeWay reports whether err is Radiance ending a reply to give its model's memory to another
// model. The model comes back for the next request.
func MadeWay(err error) bool {
	if e, ok := errors.AsType[*StreamError](err); ok {
		return e.Upstream == "" && strings.HasPrefix(e.Message, leaving)
	}
	e, ok := errors.AsType[*HTTPError](err)
	return ok && e.Upstream == "" && strings.HasPrefix(e.Message, leaving)
}

// resends reports whether to ask for a whole reply again at once because its model made way for
// another. Background work waits its turn again instead (Busy).
func resends(ctx context.Context, model string, err error) bool {
	if !MadeWay(err) || InBackground(ctx) || ctx.Err() != nil {
		return false
	}
	slog.Info("A text model made way for another; its reply is asked for again", "job", Job(ctx), "trace", Trace(ctx), "model", model)
	return true
}

var errSilent = fmt.Errorf("%w: Radiance stopped answering", ErrEnded)

// stream runs a streamed chat completion and records how it ran.
func (c *Client) stream(ctx context.Context, model string, payload []byte, delta func(string)) (ChatMessage, error) {
	t := timing{start: time.Now()}
	if c.upstream == "" {
		asked(ctx, model)
	}
	reply, err := c.read(ctx, payload, delta, &t)
	c.sample(ctx, model, Job(ctx), t, err)
	return reply, err
}

// read posts a streamed chat completion and reads its reply, timing it in t. Radiance answers a stream for a
// model that isn't open at once, with a keepalive comment while it loads the model and its own
// load timeout bounding the wait, so the only time limit here is on silence.
func (c *Client) read(ctx context.Context, payload []byte, delta func(string), t *timing) (ChatMessage, error) {
	var reply ChatMessage
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	silentErr := errSilent
	if c.upstream != "" {
		silentErr = fmt.Errorf("%w: %s stopped answering", errSilent, c.label())
	}
	quiet := time.AfterFunc(c.Silence, func() { cancel(silentErr) })
	defer quiet.Stop()
	silent := func(err error) error {
		if errors.Is(context.Cause(ctx), silentErr) {
			return silentErr
		}
		return err
	}
	loading := Loading(ctx)
	thinking, _ := ctx.Value(thinkingKey{}).(func(string))
	calling, _ := ctx.Value(callingKey{}).(func(ChatCall))
	target := c
	if c.text != nil {
		target = c.text
	}
	body, err := target.request(ctx, http.MethodPost, "/v1/chat/completions", payload)
	if err != nil {
		return reply, silent(err)
	}
	defer body.Close()
	reply.Role = "assistant"
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 4096), 2<<20)
	var content strings.Builder
	calls := map[int]*ChatCall{}
	finish := ""
	total := 0
	started := false
	for scanner.Scan() {
		quiet.Reset(c.Silence)
		if model, ok := strings.CutPrefix(scanner.Text(), ": loading model "); ok {
			t.loaded = true
			if loading != nil {
				loading(model)
				loading = nil
			}
		}
		line, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok {
			continue
		}
		line = strings.TrimSpace(line)
		if line == "[DONE]" {
			break
		}
		total += len(line)
		if total > 4<<20 {
			return reply, fmt.Errorf("%s chat stream exceeded the response limit", c.label())
		}
		var chunk struct {
			errorBody
			Choices []struct {
				Delta struct {
					Content string
					// Reasoning servers send one or both spellings of the same text.
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string
					Calls            []struct {
						ChatCall
						Index int
					} `json:"tool_calls"`
				}
				Finish string `json:"finish_reason"`
			}
			Usage   Usage
			Timings *serverTimings
		}
		if err := json.Unmarshal([]byte(line), &chunk); err != nil {
			return reply, err
		}
		if chunk.Error.Message != "" {
			msg := chunk.Error.Message
			if c.upstream != "" && IsBillingError(0, msg, chunk.Error.Code) {
				slog.Warn("Cloud gateway stream billing or account error", "code", chunk.Error.Code, "detail", wording.Truncate(msg, 500))
				msg = BillingErrorMessage
			}
			return reply, &StreamError{Message: msg, Code: chunk.Error.Code, Upstream: c.upstream}
		}
		// The usage chunk, asked for in stream_options, comes last with no choices.
		if chunk.Usage.CompletionTokens > 0 {
			reply.OutputTokens = chunk.Usage.CompletionTokens
			t.reasoned = t.reasoned || chunk.Usage.Output.ReasoningTokens > 0
			t.prompt, t.output, t.cached = chunk.Usage.PromptTokens, chunk.Usage.CompletionTokens, chunk.Usage.Cached()
		}
		if chunk.Timings != nil {
			t.server = *chunk.Timings
		}
		if len(chunk.Choices) == 0 {
			continue
		}
		choice := chunk.Choices[0]
		reasoning := cmp.Or(choice.Delta.ReasoningContent, choice.Delta.Reasoning)
		if !started && (reasoning != "" || choice.Delta.Content != "" || len(choice.Delta.Calls) > 0) {
			started = true
			begun(ctx)
		}
		if reasoning != "" {
			t.reasoning()
			if thinking != nil {
				thinking(reasoning)
			}
		}
		if choice.Delta.Content != "" {
			t.token()
			content.WriteString(choice.Delta.Content)
			if t.firstAnswer.IsZero() {
				if !t.reasoned && strings.IndexByte(choice.Delta.Content, '>') >= 0 {
					lower := strings.ToLower(content.String())
					if strings.Contains(lower, "<think>") || strings.Contains(lower, "</think>") {
						t.reasoned = true
					}
				}
				if t.reasoned && WithoutThinking(content.String()) != "" {
					t.answer()
				}
			}
			if delta != nil {
				delta(choice.Delta.Content)
			}
		}
		if len(choice.Delta.Calls) > 0 {
			t.answer()
		}
		// Parallel calls stream interleaved, each under its own index, which needn't start at 0.
		for _, c := range choice.Delta.Calls {
			call := calls[c.Index]
			if call == nil {
				call = &ChatCall{Type: "function"}
				calls[c.Index] = call
			}
			if c.ID != "" {
				call.ID = c.ID
			}
			call.Function.Name += c.Function.Name
			call.Function.Arguments += c.Function.Arguments
			if calling != nil {
				calling(*call)
			}
		}
		if choice.Finish != "" {
			finish = choice.Finish
		}
	}
	if err := scanner.Err(); err != nil {
		if err = silent(err); ctx.Err() == nil {
			err = fmt.Errorf("%w: %w", ErrEnded, err)
		}
		return reply, err
	}
	reply.Content = WithoutThinking(content.String())
	for _, index := range slices.Sorted(maps.Keys(calls)) {
		reply.Calls = append(reply.Calls, *calls[index])
	}
	reply.CutShort, reply.Reasoned = Unfinished(finish, reply.Content), t.reasoned
	switch finish {
	case "stop", "length":
		if len(reply.Calls) > 0 {
			return reply, fmt.Errorf("%s ended with unfinished tool calls", c.label())
		}
	case "content_filter", "sensitive":
		return reply, fmt.Errorf("%w: %s", ErrRefused, c.label())
	case "tool_calls":
		if len(reply.Calls) == 0 {
			return reply, fmt.Errorf("%s ended without tool calls", c.label())
		}
		for _, call := range reply.Calls {
			if call.ID == "" || call.Function.Name == "" || !json.Valid([]byte(call.Function.Arguments)) {
				return reply, fmt.Errorf("%s returned an incomplete tool call", c.label())
			}
		}
	default:
		if c.upstream != "" {
			return reply, fmt.Errorf("%w: %s ended without a completion: %q", ErrEnded, c.label(), finish)
		}
		return reply, fmt.Errorf("%w without a completion: %q", ErrEnded, finish)
	}
	return reply, nil
}
