// Package remote is how Studio calls other servers: a JSON client for one it is set up with, and one for public
// addresses people give, which refuses private networks.
package remote

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Client struct {
	Base  *url.URL
	token string
	http  *http.Client
}

// Error is an upstream refusal with the start of its body, which can name the reason, and the
// message its JSON error gives, as {"error":"…"} or {"error":{"message":"…"}}.
type Error struct {
	Status  int
	Detail  string
	Message string
	// RetryAfter is how long the upstream asked to be left alone, zero when it didn't say.
	RetryAfter time.Duration
}

func (e *Error) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("upstream returned HTTP %d", e.Status)
	}
	return "The provider refused this: " + e.Message
}

func message(detail []byte) string {
	var body struct{ Error json.RawMessage }
	var text string
	var nested struct{ Message string }
	if json.Unmarshal(detail, &body) != nil || json.Unmarshal(body.Error, &text) == nil {
		return text
	}
	json.Unmarshal(body.Error, &nested)
	return nested.Message
}

// FollowSameHost is an http.Client CheckRedirect that follows one redirect within the host that
// was first asked and returns any other redirect unfollowed.
func FollowSameHost(req *http.Request, via []*http.Request) error {
	if len(via) > 1 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != via[0].URL.Scheme {
		return http.ErrUseLastResponse
	}
	return nil
}

func New(origin, key string, timeout time.Duration) (*Client, error) {
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("provide an HTTP or HTTPS upstream URL")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 24
	return &Client{Base: u, token: key, http: &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: FollowSameHost}}, nil
}

// Via has every request go over transport, such as a test's in-memory network, and returns c.
func (c *Client) Via(transport http.RoundTripper) *Client {
	c.http.Transport = transport
	return c
}

func (c *Client) JSON(ctx context.Context, method, path string, body []byte, out any) error {
	return c.json(ctx, method, path, body, nil, out)
}

// Order posts a request that costs money. It calls sending once, before any of the body leaves, and
// an error from sending keeps the body back, so the upstream has nothing to act on.
func (c *Client) Order(ctx context.Context, path string, body []byte, sending func() error, out any) error {
	return c.json(ctx, http.MethodPost, path, body, sync.OnceValue(sending), out)
}

// heldBody is a request body read only once before allows it.
type heldBody struct {
	io.Reader
	before func() error
}

func (b heldBody) Read(p []byte) (int, error) {
	if err := b.before(); err != nil {
		return 0, err
	}
	return b.Reader.Read(p)
}

func (heldBody) Close() error { return nil }

func (c *Client) json(ctx context.Context, method, path string, body []byte, sending func() error, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, c.Base.String()+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	if sending != nil {
		// NewRequest has set the length, so the transport reads none of the body before it sends it.
		req.GetBody = func() (io.ReadCloser, error) { return heldBody{bytes.NewReader(body), sending}, nil }
		req.Body, _ = req.GetBody()
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Studio")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		detail, _ := io.ReadAll(io.LimitReader(res.Body, 16<<10))
		return &Error{Status: res.StatusCode, Detail: string(detail), Message: message(detail), RetryAfter: retryAfter(res.Header.Get("Retry-After"))}
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(out)
}

// retryAfter reads a Retry-After header, in seconds or as a date.
func retryAfter(value string) time.Duration {
	if seconds, err := strconv.Atoi(value); err == nil && seconds > 0 {
		return time.Duration(seconds) * time.Second
	}
	if at, err := http.ParseTime(value); err == nil {
		return max(time.Until(at), 0)
	}
	return 0
}

const maxMedia = 128 << 20

type boundedBody struct {
	io.ReadCloser
	remaining int64
}

func (b *boundedBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p[:min(int64(len(p)), b.remaining+1)])
	b.remaining -= int64(n)
	if b.remaining < 0 {
		return 0, fmt.Errorf("upstream media exceeds 128 MiB")
	}
	return n, err
}

// Download sends no upstream credentials. Hosts outside the upstream origin must be explicitly allowed.
func (c *Client) Download(ctx context.Context, raw string, hosts []string) (io.ReadCloser, error) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Host == "" {
		return nil, fmt.Errorf("upstream media URL is invalid")
	}
	if (u.Scheme != c.Base.Scheme || u.Host != c.Base.Host) && (u.Scheme != "https" || u.Port() != "" || !slices.Contains(hosts, strings.ToLower(u.Hostname()))) {
		return nil, fmt.Errorf("upstream media URL %s://%s is outside the configured destinations", u.Scheme, u.Host)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		res.Body.Close()
		return nil, &Error{Status: res.StatusCode}
	}
	if res.ContentLength > maxMedia {
		res.Body.Close()
		return nil, fmt.Errorf("upstream media exceeds 128 MiB")
	}
	return &boundedBody{res.Body, maxMedia}, nil
}

// Redirect asks where the upstream sends a GET of path, without following it. It is empty when the
// upstream answers in place.
func (c *Client) Redirect(ctx context.Context, path string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.Base.String()+path, nil)
	if err != nil {
		return "", err
	}
	asked := *c.http
	asked.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, err := asked.Do(req)
	if err != nil {
		return "", err
	}
	res.Body.Close()
	if res.StatusCode < 300 || res.StatusCode >= 400 {
		return "", nil
	}
	return res.Header.Get("Location"), nil
}
