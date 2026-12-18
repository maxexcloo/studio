package radiance

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

type Client struct {
	url, key string
	http     *http.Client
	// patient waits for response headers as long as the request's context allows, for calls that
	// Radiance answers only once it has loaded the model.
	patient *http.Client
	// Silence is how long a chat stream may send nothing, Radiance's keepalives while it loads the
	// model included, before Studio gives up on it.
	Silence time.Duration

	// Fits keeps what Radiance said of adapters on a model across restarts (LoRAFits); nil keeps
	// nothing.
	Fits *store.Store

	mu sync.Mutex
	// basis is LoRAFits' latest read of Radiance's build and cards.
	basis fitBasis
}

// loadWait bounds a call that Radiance answers only after loading a cold model without streaming
// keepalives, such as listing LoRAs; it matches the fleet's scheduler.load-timeout in kubelab.
const loadWait = 10 * time.Minute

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

// At is a client for another Radiance address with the same key.
func (c *Client) At(origin string) *Client { return New(origin, c.key) }

type HTTPError struct {
	Status  int
	Message string
	// Code is the error.code Radiance gave, such as insufficient_memory or weights_unavailable.
	Code string
	// RetryAfter is how long a refusal asked Studio to wait, from its Retry-After seconds.
	RetryAfter time.Duration
}

func (e *HTTPError) Error() string {
	if e.refused() {
		return LoadRefusal
	}
	if reason, ok := loadFailures[e.Code]; ok {
		return reason
	}
	if e.Message == "" {
		return fmt.Sprintf("Radiance returned HTTP %d", e.Status)
	}
	return fmt.Sprintf("Radiance returned HTTP %d: %s", e.Status, e.Message)
}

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

// LoadFailure is the short reason for a Radiance load failure code, empty for any other.
func LoadFailure(code string) string { return loadFailures[code] }

// Temporary is an error a retry may not meet again: 429, 503 or another 5xx but 500 and 501, which
// say the request or model will never work, or a lost connection. A failed model load is permanent
// whatever its status, as the run already sent it again while Radiance said it may pass, and so is
// what Studio or Radiance decided about the request itself, such as a failed video or a missing reference.
func Temporary(err error) bool {
	var response *HTTPError
	if errors.As(err, &response) {
		return LoadFailure(response.Code) == "" && (response.Status == 429 || response.Status > 501)
	}
	return lost(err)
}

// lost reports a connection that failed or dropped, as while Radiance restarts.
func lost(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var network net.Error
	return errors.As(err, &network) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.ECONNREFUSED)
}

// Again reports how long to wait before sending a request again that Radiance couldn't take
// yet: a 503 while it loads the model or a 429 while its queue is full, after its Retry-After
// (at most maxRetryAfter), or a connection lost while it restarts. Anything else, cancellation included, isn't worth another
// try.
func Again(err error) (time.Duration, bool) {
	var response *HTTPError
	switch {
	case errors.As(err, &response):
		if response.Status != http.StatusServiceUnavailable && response.Status != http.StatusTooManyRequests {
			return 0, false
		}
		return min(cmp.Or(response.RetryAfter, 5*time.Second), maxRetryAfter), true
	case lost(err):
		return 5 * time.Second, true
	}
	return 0, false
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
		return nil, &HTTPError{Status: res.StatusCode, Message: body.Error.Message, Code: body.Error.Code, RetryAfter: time.Duration(seconds) * time.Second}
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

func (c *Client) Models(ctx context.Context) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var models json.RawMessage
	err := c.json(ctx, http.MethodGet, "/v1/models", nil, &models)
	return models, err
}

func Size(value string) (int, int) {
	width, height, _ := strings.Cut(value, "x")
	w, _ := strconv.Atoi(width)
	h, _ := strconv.Atoi(height)
	return w, h
}
