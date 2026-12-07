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
	"sync/atomic"
	"syscall"
	"time"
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
	// down is set when Radiance could not be reached or answered 5xx, as it does through the proxy
	// while restarting, so the next other answer counts as a reconnect.
	down        atomic.Bool
	reconnected func()
}

// OnReconnect runs f, in its own goroutine, whenever Radiance answers after being down.
// Set it before the client is used.
func (c *Client) OnReconnect(f func()) { c.reconnected = f }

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

type HTTPError struct {
	Status  int
	Message string
	// RetryAfter is how long a refusal asked Studio to wait, from its Retry-After seconds.
	RetryAfter time.Duration
}

func (e *HTTPError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("Radiance returned HTTP %d", e.Status)
	}
	return fmt.Sprintf("Radiance returned HTTP %d: %s", e.Status, e.Message)
}

// Temporary is an error a retry may not meet again: no answer, 429 or a 5xx other than 501, which
// says the model will never serve the request.
func Temporary(err error) bool {
	var response *HTTPError
	return !errors.As(err, &response) || response.Status == 429 || response.Status >= 500 && response.Status != http.StatusNotImplemented
}

// Again reports how long to wait before sending a request again that Radiance couldn't take
// yet: a 503 while it loads the model, after its Retry-After, or a connection lost while it
// restarts. Anything else, cancellation included, isn't worth another try.
func Again(err error) (time.Duration, bool) {
	var response *HTTPError
	switch {
	case errors.As(err, &response):
		if response.Status != http.StatusServiceUnavailable {
			return 0, false
		}
		return cmp.Or(response.RetryAfter, 5*time.Second), true
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return 0, false
	case errors.As(err, new(*net.OpError)), errors.Is(err, io.ErrUnexpectedEOF), errors.Is(err, syscall.ECONNRESET),
		errors.Is(err, syscall.ECONNREFUSED):
		return 5 * time.Second, true
	}
	return 0, false
}

type errorBody struct {
	Error struct {
		Message string `json:"message"`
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
	req.Header.Set("Authorization", "Bearer "+c.key)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	client := c.http
	if ctx.Value(patientKey{}) != nil {
		client = c.patient
	}
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() == nil {
			c.down.Store(true)
		}
		return nil, err
	}
	if res.StatusCode >= 500 {
		c.down.Store(true)
	} else if c.down.CompareAndSwap(true, false) && c.reconnected != nil {
		go c.reconnected()
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		defer res.Body.Close()
		var body errorBody
		_ = json.NewDecoder(io.LimitReader(res.Body, 16<<10)).Decode(&body)
		seconds, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		return nil, &HTTPError{Status: res.StatusCode, Message: body.Error.Message, RetryAfter: time.Duration(seconds) * time.Second}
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
