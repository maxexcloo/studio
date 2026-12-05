package radiance

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// Upscaler is Studio's upscale sidecar beside Radiance, reached through Radiance's address: one
// engine per path prefix, such as /seedvr2/studio/worker/upscale, each taking one job at a time.
type Upscaler struct {
	client *Client
	token  string
}

func (c *Client) Upscaler(token string) *Upscaler { return &Upscaler{c, token} }

// UpscaleInventory is what an engine has installed: SeedVR2 lists its weights, others say ready.
type UpscaleInventory struct {
	Engine  string   `json:"engine"`
	Ready   bool     `json:"ready"`
	Weights []string `json:"weights"`
}

type UpscaleStatus struct {
	Status string `json:"status"`
	Error  string `json:"error"`
}

func (u *Upscaler) do(ctx context.Context, method, engine, path string, query url.Values, body []byte) (*http.Response, error) {
	target := u.client.url + "/" + url.PathEscape(engine) + "/studio/worker/upscale" + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Studio-Worker-Token", u.token)
	res, err := u.client.http.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		defer res.Body.Close()
		// The sidecar answers errors in plain text.
		text, _ := io.ReadAll(io.LimitReader(res.Body, 4<<10))
		return nil, &HTTPError{Status: res.StatusCode, Message: strings.TrimSpace(string(text))}
	}
	return res, nil
}

func (u *Upscaler) Inventory(ctx context.Context, engine string) (UpscaleInventory, error) {
	var inventory UpscaleInventory
	res, err := u.do(ctx, http.MethodGet, engine, "", nil, nil)
	if err != nil {
		return inventory, err
	}
	defer res.Body.Close()
	err = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&inventory)
	return inventory, err
}

// Start sends a PNG source and its settings; the sidecar answers 409 while it runs another job.
func (u *Upscaler) Start(ctx context.Context, engine, id string, settings url.Values, png []byte) error {
	res, err := u.do(ctx, http.MethodPut, engine, "/"+id, settings, png)
	if err == nil {
		res.Body.Close()
	}
	return err
}

func (u *Upscaler) Status(ctx context.Context, engine, id string) (UpscaleStatus, error) {
	var status UpscaleStatus
	res, err := u.do(ctx, http.MethodGet, engine, "/"+id, nil, nil)
	if err != nil {
		return status, err
	}
	defer res.Body.Close()
	err = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&status)
	return status, err
}

// Result reads a finished job's PNG.
func (u *Upscaler) Result(ctx context.Context, engine, id string) (io.ReadCloser, error) {
	res, err := u.do(ctx, http.MethodGet, engine, "/"+id, url.Values{"result": {"1"}}, nil)
	if err != nil {
		return nil, err
	}
	return res.Body, nil
}

// Stop cancels a running job, or with discard deletes a finished one's files.
func (u *Upscaler) Stop(ctx context.Context, engine, id string, discard bool) error {
	var query url.Values
	if discard {
		query = url.Values{"discard": {"1"}}
	}
	res, err := u.do(ctx, http.MethodDelete, engine, "/"+id, query, nil)
	if err == nil {
		res.Body.Close()
	}
	return err
}
