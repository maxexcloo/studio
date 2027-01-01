// Package radiance is the client of Radiance, and of a cloud gateway that takes chat and embeddings as it does: their
// models and LoRAs, the fleet, media jobs, chat, vision and embedding requests, and what their errors mean. It
// sends a request as it is given, and tells whoever keeps count how it ran.
//
// What a request is for stays out: a text model's job, prompt, preset and reply (llm/asking), which model is asked
// (llm/choosing), when background work goes (upkeep), and how generation jobs queue. So the client can serve them
// all, and importing any of them fails a test.
package radiance

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/wording"
	"golang.org/x/sync/singleflight"
)

type Client struct {
	url, key string
	// keyEnv names the environment variable Probe suggests when this server requires a key.
	keyEnv string
	// withheld is whether Studio has a key this client doesn't send, its host not the configured one.
	withheld bool
	// upstream labels errors from this client ("Radiance" when empty, "Cloud gateway" for Bifrost).
	upstream string
	// text is an optional separate OpenAI-compatible server for local text, vision and embedding
	// requests; nil when one Radiance server handles all models.
	text *Client
	http *http.Client
	// patient waits for response headers as long as the request's context allows, for calls that
	// Radiance answers only once it has loaded the model.
	patient *http.Client
	// Silence is how long a chat stream may send nothing, Radiance's keepalives while it loads the
	// model included, before Studio gives up on it.
	Silence time.Duration

	// Fits keeps what Radiance said of adapters on a model (LoRAFits) and of its capabilities across
	// restarts; nil keeps nothing.
	Fits *models.Store
	// Samples is told how chat, embedding and mask requests ran; nil is told nothing, and the requests go
	// as they do with one.
	Samples Samples
	// Turn waits until a chat or vision request for model may go and names the model to ask, such
	// as a pool's member that fits beside people's work, and done, called once the request ends;
	// nil sends it at once to model.
	Turn func(ctx context.Context, model string) (asked string, done func(), err error)
	// Gateway is the Cloud plugin's text gateway, which serves the cloud models Embed and EmbedImages
	// are asked for; nil without one.
	Gateway *Client
	// ResolveModel maps a Studio cloud model ID to the model ID expected by this gateway; when nil,
	// modelnames.GatewayID is used.
	ResolveModel func(string) string
	// ModelsTTL is how long GET /v1/models responses are cached before fetching again; when 0 and
	// Fits is set, defaultModelsTTL applies. Fleet writes invalidate the cache immediately.
	ModelsTTL time.Duration
	// FleetTTL is how long GET /admin/fleet responses are cached before fetching again; when 0 and
	// Fits is set, defaultFleetTTL applies. Job starts/completions and fleet writes invalidate it.
	FleetTTL time.Duration

	mu sync.Mutex
	// maskModel is the mask model chosen, models.mask; empty while none is.
	maskModel string
	// basis is LoRAFits' latest read of Radiance's build and cards.
	basis fitBasis
	// models keeps the latest GET /v1/models response for modelsTTL; invalidated on fleet writes.
	models   *listing
	modelsAt time.Time
	// fleetCache keeps the latest GET /admin/fleet snapshot for fleetTTL.
	fleetCache Fleet
	fleetAt    time.Time
	// modelsWrites and fleetWrites count invalidations, so a read begun before one is neither kept
	// nor joined after it.
	modelsWrites, fleetWrites int
	// reads shares one refresh of either among the callers that want it at once.
	reads singleflight.Group
	// failedLoads is the failure last logged of each model that hasn't opened since (logFailedLoads).
	failedLoads map[string]string
}

// LoadWait bounds a call that Radiance answers only after loading a cold model without streaming
// keepalives, such as listing LoRAs; it matches the fleet's scheduler.load-timeout in kubelab.
const LoadWait = 10 * time.Minute

type patientKey struct{}

func New(origin, key string) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 2 * time.Minute
	patient := transport.Clone()
	patient.ResponseHeaderTimeout = 0
	redirect := func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{
		url: strings.TrimRight(origin, "/"), key: key, Silence: 45 * time.Second,
		http:    &http.Client{Transport: transport, CheckRedirect: redirect},
		patient: &http.Client{Transport: patient, CheckRedirect: redirect},
	}
}

// Via has every request go over transport, such as a test's in-memory network, and returns c.
func (c *Client) Via(transport http.RoundTripper) *Client {
	c.http.Transport, c.patient.Transport = transport, transport
	return c
}

// NewGateway creates a client for an OpenAI-compatible cloud chat gateway (such as Bifrost) so
// HTTP and stream errors are attributed to the gateway rather than Radiance.
func NewGateway(origin, key string) *Client {
	c := New(origin, key)
	c.upstream = "Cloud gateway"
	return c
}

// WithTextServer routes local text, vision and embedding requests to a separate OpenAI-compatible
// server (such as a second Radiance instance, llama.cpp or vLLM) while keeping media generation
// on c. An empty origin clears the separate server.
func (c *Client) WithTextServer(origin, key string) *Client {
	origin = strings.TrimSpace(origin)
	if origin == "" {
		c.text = nil
		return c
	}
	t := New(origin, key)
	t.keyEnv = "STUDIO_RADIANCE_TEXT_API_KEY"
	c.text = t
	return c
}

// URL is the address this client reaches.
func (c *Client) URL() string { return c.url }

// TextURL is the separate local text server's address, or "" when unset.
func (c *Client) TextURL() string {
	if c.text == nil {
		return ""
	}
	return c.text.url
}

// ReachText checks whether the separate local text server answers /v1/models, or nil when unset.
func (c *Client) ReachText(ctx context.Context) error {
	if c.text == nil {
		return nil
	}
	return c.text.Reach(ctx)
}

// Health asks Radiance for its models, past the cache, so it says whether Radiance answers now.
func (c *Client) Health(ctx context.Context) error {
	var models json.RawMessage
	return c.json(ctx, http.MethodGet, "/v1/models", nil, &models)
}

// IsGateway reports whether this client asks a cloud gateway (NewGateway) rather than Radiance.
func (c *Client) IsGateway() bool { return c.upstream != "" }

func (c *Client) label() string { return cmp.Or(c.upstream, "Radiance") }

// At is a client for another Radiance address, which gets the key only on the host it is kept for.
func (c *Client) At(origin string) *Client {
	other := New(origin, "")
	here, _ := url.Parse(c.url)
	there, err := url.Parse(other.url)
	if err == nil && here != nil && here.Scheme == there.Scheme && strings.EqualFold(here.Host, there.Host) {
		other.key = c.key
	}
	other.withheld = c.key != "" && other.key == ""
	other.upstream = c.upstream
	return other
}

type HTTPError struct {
	Status  int
	Message string
	// Upstream names the service that returned this error; empty means Radiance.
	Upstream string
	// Code is the error.code Radiance gave, such as insufficient_memory or weights_unavailable.
	Code string
	// RetryAfter is how long a refusal asked Studio to wait, from its Retry-After seconds.
	RetryAfter time.Duration
	// Withheld marks a gateway that can't serve the request's model at all, whatever it asks.
	Withheld bool
}

func (e *HTTPError) Error() string {
	if e.Upstream == "" {
		if e.refused() {
			return LoadRefusal
		}
		if reason, ok := loadFailures[e.Code]; ok {
			return reason
		}
	}
	upstream := cmp.Or(e.Upstream, "Radiance")
	if e.Message == "" {
		return fmt.Sprintf("%s returned HTTP %d", upstream, e.Status)
	}
	return fmt.Sprintf("%s returned HTTP %d: %s", upstream, e.Status, e.Message)
}

var (
	billingPattern = regexp.MustCompile(`(?i)\b(billing|insufficient[ _-]?(?:credits?|funds?|quota|balance)|out of credits?|used all (?:available )?credits?|credit balance|spending limit|monthly limit|payment required|exceeded your current quota|account (?:balance|limit|suspended|disabled)|top up|plan limit)\b`)
	urlPattern     = regexp.MustCompile(`(?i)https?://\S+`)
	// internalPattern matches a URL, an absolute or nested path, a model file, a network address or
	// a credential.
	internalPattern = regexp.MustCompile(`(?i)://|(?:^|[\s"'(=:\[])(?:~?/|[a-z]:\\)[\w.-]+|\w/[\w.-]+/|\.(?:safetensors|gguf)\b|` +
		`\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b|\b[a-z][\w.-]*:\d{4,5}\b|\bbearer\s+\S|\bsk-\w|[a-z0-9]{32,}`)
)

// SafeMessage is a server's error message when it can go on an everyday screen, or empty when it
// holds a URL, path, network address or credential.
func SafeMessage(message string) string {
	if internalPattern.MatchString(message) {
		return ""
	}
	return strings.TrimSpace(message)
}

// IsBillingError reports whether an upstream status/message/code describes a billing, quota or
// account-credit problem whose raw provider text (often containing billing URLs) should not be
// shown to users.
func IsBillingError(status int, message, code string) bool {
	if status == http.StatusPaymentRequired {
		return true
	}
	combined := code + " " + message
	if billingPattern.MatchString(combined) {
		return true
	}
	return (status == http.StatusBadGateway || status == http.StatusTooManyRequests || status == http.StatusForbidden) && urlPattern.MatchString(combined)
}

// BillingErrorMessage is the neutral message shown when a cloud provider rejects a request due to
// an account, credit or billing limit.
const BillingErrorMessage = "The cloud provider could not complete this request due to an account or billing limit"

// GatewayErrorMessage is the neutral message shown when a cloud gateway returns a 502 error.
const GatewayErrorMessage = "The cloud provider is temporarily unavailable"

// loadFailures are what Radiance's load failure codes say to a person. The first three come with
// a 503 and Retry-After, the last two with a 500.
var loadFailures = map[string]string{
	"insufficient_memory": "Not enough memory right now",
	"load_failed":         "The model failed to load",
	"load_timeout":        "The model took too long to load",
	"unsupported":         "Not supported on this machine",
	"weights_unavailable": "Model files missing",
}

// LoadRefusal is what a person sees once Radiance has kept refusing to load a model: its fleet
// answers 500 unsupported when the model can't fit beside what other models pin in host memory,
// which may pass, and tries a fresh load 15 seconds later.
const LoadRefusal = "The model could not be loaded because the machine's memory is in use"

// refused reports Radiance's refusal to load the model, as against a request it can't serve.
func (e *HTTPError) refused() bool {
	return e.Status == http.StatusInternalServerError && e.Code == "unsupported" &&
		strings.HasPrefix(e.Message, "model '") && strings.Contains(e.Message, "could not be loaded")
}

// Refused reports whether err is Radiance refusing to load the model, which a later try may not meet.
func Refused(err error) bool {
	response, ok := errors.AsType[*HTTPError](err)
	return ok && response.refused()
}

// Crowded are the reasons a person sees for a load that failed on what else the machine holds or
// runs: no memory, a refused load or a load that ran out of time. Each may pass, so its job is sent
// again first; one that still fails counts towards pausing its model (`queue.Breaker`), and Dream
// rests the model sooner, apart from its other failures.
func Crowded() []string {
	return []string{LoadRefusal, loadFailures["insufficient_memory"], loadFailures["load_timeout"]}
}

// LoadFailed reports whether a failed job's reason is its model not loading, whatever the cause.
func LoadFailed(reason string) bool {
	return reason == LoadRefusal || slices.Contains(slices.Collect(maps.Values(loadFailures)), reason)
}

// FixedSteps reports Radiance refusing a step count on a video model that runs only the schedule it
// was trained on, which the model's card says only once the model has opened.
func FixedSteps(err error) bool {
	response, ok := errors.AsType[*HTTPError](err)
	return ok && response.Status == http.StatusBadRequest &&
		strings.Contains(response.Message, "num_inference_steps: this model runs the schedule it was trained on")
}

// LoadFailure is the short reason for a Radiance load failure code, empty for any other.
func LoadFailure(code string) string { return loadFailures[code] }

// Temporary is an error a retry may not meet again: 429, 503 or another 5xx but 500 and 501, which
// say the request or model will never work, or a lost connection. A failed model load is permanent
// whatever its status, as the run already sent it again while Radiance said it may pass, and so is
// what Studio or Radiance decided about the request itself, such as a failed video or a missing reference.
func Temporary(err error) bool {
	if response, ok := errors.AsType[*HTTPError](err); ok {
		return LoadFailure(response.Code) == "" && (response.Status == 429 || response.Status > 501)
	}
	return Lost(err)
}

// FileError reports Studio's own storage failing. It isn't a lost connection, though the system
// error inside it satisfies net.Error.
func FileError(err error) bool {
	_, path := errors.AsType[*fs.PathError](err)
	_, link := errors.AsType[*os.LinkError](err)
	return path || link
}

// Lost reports a connection that failed or dropped, as while Radiance restarts.
func Lost(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || FileError(err) {
		return false
	}
	_, network := errors.AsType[net.Error](err)
	return network || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.ECONNREFUSED)
}

// Again reports how long to wait before sending a request again that Radiance couldn't take
// yet: a 503 while it loads the model or a 429 while its queue is full, after its Retry-After
// (at most maxRetryAfter), or a connection lost while it restarts. Anything else, cancellation included, isn't worth another
// try.
func Again(err error) (time.Duration, bool) {
	if response, ok := errors.AsType[*HTTPError](err); ok {
		if response.Status != http.StatusServiceUnavailable && response.Status != http.StatusTooManyRequests {
			return 0, false
		}
		return min(cmp.Or(response.RetryAfter, 5*time.Second), maxRetryAfter), true
	}
	if Lost(err) {
		return 5 * time.Second, true
	}
	return 0, false
}

// Busy reports whether err means Radiance or the cloud gateway is busy (429, 503), did not answer,
// gave the model's memory to another or can't serve the model at all, so the request should wait
// rather than count against what it was for.
func Busy(err error) bool {
	if response, ok := errors.AsType[*HTTPError](err); ok {
		return response.Status == 429 || response.Status == 503 || response.Withheld
	}
	_, transport := errors.AsType[*url.Error](err)
	return transport || MadeWay(err) || errors.Is(err, errSilent) || errors.Is(err, context.DeadlineExceeded)
}

// maxRetryAfter caps how long a refusal's Retry-After holds a request.
const maxRetryAfter = time.Minute

type errorBody struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Type    string `json:"type"`
	} `json:"error"`
}

func (c *Client) request(ctx context.Context, method, path string, payload []byte) (io.ReadCloser, error) {
	if payload == nil {
		return c.send(ctx, method, path, "", nil)
	}
	return c.send(ctx, method, path, "application/json", payload)
}

func (c *Client) send(ctx context.Context, method, path, contentType string, payload []byte) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.url+path, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	if c.key != "" {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c.upstream == "" {
		req.Header.Set("traceparent", traceparent(ctx))
	}
	client := c.http
	if ctx.Value(patientKey{}) != nil {
		client = c.patient
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		defer res.Body.Close()
		var body errorBody
		_ = json.NewDecoder(io.LimitReader(res.Body, 16<<10)).Decode(&body)
		seconds, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		seconds = max(seconds, 0)
		msg := body.Error.Message
		if c.upstream != "" {
			switch {
			case IsBillingError(res.StatusCode, msg, body.Error.Code):
				slog.Warn("Cloud gateway billing or account error", "status", res.StatusCode, "code", body.Error.Code, "detail", wording.Truncate(msg, 500))
				msg = BillingErrorMessage
			case res.StatusCode == http.StatusBadGateway && msg != "":
				slog.Warn("Cloud gateway error", "status", res.StatusCode, "code", body.Error.Code, "detail", wording.Truncate(msg, 500))
				msg = GatewayErrorMessage
			case urlPattern.MatchString(msg):
				slog.Warn("Cloud gateway error contained a URL", "status", res.StatusCode, "code", body.Error.Code, "detail", wording.Truncate(msg, 500))
				msg = strings.TrimSpace(urlPattern.ReplaceAllString(msg, ""))
			}
		}
		return nil, &HTTPError{Status: res.StatusCode, Message: msg, Upstream: c.upstream, Code: body.Error.Code, RetryAfter: time.Duration(seconds) * time.Second}
	}
	return res.Body, nil
}

func (c *Client) json(ctx context.Context, method, path string, payload []byte, target any) error {
	body, err := c.request(ctx, method, path, payload)
	return decodeBody(body, err, target)
}

func decodeBody(body io.ReadCloser, err error, target any) error {
	if err != nil {
		return err
	}
	defer body.Close()
	return json.NewDecoder(io.LimitReader(body, 8<<20)).Decode(target)
}

func Size(value string) (int, int) {
	width, height, _ := strings.Cut(value, "x")
	w, _ := strconv.Atoi(width)
	h, _ := strconv.Atoi(height)
	return w, h
}

// turn waits for a chat or vision request's turn and names the model it asks (Turn).
func (c *Client) turn(ctx context.Context, model string) (string, func(), error) {
	if c.Turn == nil {
		return model, func() {}, nil
	}
	return c.Turn(ctx, model)
}
