// Package downloader fetches model and LoRA files from Hugging Face and Civitai into Radiance's
// models volume. The server (cmd/studio-downloader) is its own service with that volume mounted;
// Studio reaches it through Client.
package downloader

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Download states.
const (
	Queued      = "queued"
	Downloading = "downloading"
	Done        = "done"
	Failed      = "failed"
	Cancelled   = "cancelled"
)

// Request asks for one file from a source URL into a directory.
type Request struct {
	URL       string `json:"url"`
	Directory string `json:"directory"`
	Name      string `json:"name"`
	// SHA256 is the checksum the source publishes, when the caller knows it.
	SHA256 string `json:"sha256,omitempty"`
}

type Download struct {
	ID        string `json:"id"`
	URL       string `json:"url"`
	Directory string `json:"directory"`
	Name      string `json:"name"`
	// Path is where the file lands inside the pod, the path Radiance sees.
	Path     string `json:"path"`
	State    string `json:"state"`
	Received int64  `json:"received"`
	Total    int64  `json:"total,omitempty"`
	SHA256   string `json:"sha256,omitempty"`
	// Verified reports that the file matched a checksum its source published.
	Verified bool   `json:"verified"`
	Error    string `json:"error,omitempty"`
	Started  int64  `json:"started"`
	Finished int64  `json:"finished,omitempty"`
}

// Active reports whether a download is still queued or running.
func (d Download) Active() bool { return d.State == Queued || d.State == Downloading }

type File struct {
	Directory string `json:"directory"`
	Name      string `json:"name"`
	Path      string `json:"path"`
	Size      int64  `json:"size"`
	Modified  int64  `json:"modified"`
	// Type and Family are what Studio's Library records say of the file; the downloader sets neither.
	Type   string `json:"type,omitempty"`
	Family string `json:"family,omitempty"`
}

type Listing struct {
	Files     []File     `json:"files"`
	Downloads []Download `json:"downloads"`
}

// Error is the downloader's refusal, with its message.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string {
	return fmt.Sprintf("downloader returned HTTP %d: %s", e.Status, e.Message)
}

type Client struct {
	base string
	key  string
	http *http.Client
}

func NewClient(base, key string) *Client {
	return &Client{base: strings.TrimRight(base, "/"), key: key, http: &http.Client{}}
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(raw)
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	res, err := c.send(ctx, method, path, reader)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if out == nil {
		return nil
	}
	return json.NewDecoder(res.Body).Decode(out)
}

func (c *Client) send(ctx context.Context, method, path string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 300 {
		defer res.Body.Close()
		var problem struct{ Error string }
		_ = json.NewDecoder(io.LimitReader(res.Body, 4<<10)).Decode(&problem)
		return nil, &Error{Status: res.StatusCode, Message: problem.Error}
	}
	return res, nil
}

func (c *Client) List(ctx context.Context) (Listing, error) {
	var listing Listing
	return listing, c.do(ctx, http.MethodGet, "/v1/files", nil, &listing)
}

func (c *Client) Start(ctx context.Context, r Request) (Download, error) {
	var d Download
	return d, c.do(ctx, http.MethodPost, "/v1/downloads", r, &d)
}

// Cancel stops a download in flight, or forgets a finished one.
func (c *Client) Cancel(ctx context.Context, id string) (Download, error) {
	var d Download
	return d, c.do(ctx, http.MethodDelete, "/v1/downloads/"+url.PathEscape(id), nil, &d)
}

func (c *Client) Remove(ctx context.Context, directory, name string) error {
	return c.do(ctx, http.MethodDelete, "/v1/files/"+url.PathEscape(directory)+"/"+escapeName(name), nil, nil)
}

// Follow calls update with each state of a download until it finishes or the stream ends.
func (c *Client) Follow(ctx context.Context, id string, update func(Download)) error {
	res, err := c.send(ctx, http.MethodGet, "/v1/downloads/"+url.PathEscape(id)+"/events", nil)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	lines := bufio.NewScanner(res.Body)
	for lines.Scan() {
		var d Download
		if err := json.Unmarshal(lines.Bytes(), &d); err != nil {
			return err
		}
		update(d)
		if !d.Active() {
			return nil
		}
	}
	if err := lines.Err(); err != nil {
		return err
	}
	return io.ErrUnexpectedEOF
}

func escapeName(name string) string {
	parts := strings.Split(name, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
