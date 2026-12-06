package radiance

import (
	"bytes"
	"context"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"time"
)

// Restoration is what a restoration model's card says /v1/upscales takes; only such a model's
// card carries it.
type Restoration struct {
	Scales          []int `json:"scales"`
	MaxOutputPixels int   `json:"max_output_pixels"`
}

// Upscale is a /v1/upscales job: queued, in_progress, cancelling, completed, failed or cancelled.
type Upscale struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	Progress int    `json:"progress"`
	Error    string `json:"error"`
}

// StartUpscale queues a PNG's upscale to size (WIDTHxHEIGHT, at the source's aspect ratio). The
// model runs one at a time, so Radiance refuses another with 429 while one runs.
func (c *Client) StartUpscale(ctx context.Context, model string, png []byte, size string) (Upscale, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", multipart.FileContentDisposition("source", "source.png"))
	header.Set("Content-Type", "image/png")
	part, err := form.CreatePart(header)
	if err == nil {
		_, err = part.Write(png)
	}
	for _, field := range [][2]string{{"model", model}, {"size", size}} {
		if err == nil {
			err = form.WriteField(field[0], field[1])
		}
	}
	if err == nil {
		err = form.Close()
	}
	var u Upscale
	if err != nil {
		return u, err
	}
	response, err := c.send(ctx, http.MethodPost, "/v1/upscales", form.FormDataContentType(), body.Bytes())
	return u, decodeBody(response, err, &u)
}

func (c *Client) Upscale(ctx context.Context, id string) (Upscale, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var u Upscale
	err := c.json(ctx, http.MethodGet, upscalePath(id), nil, &u)
	return u, err
}

// UpscaleContent reads a completed upscale's PNG.
func (c *Client) UpscaleContent(ctx context.Context, id string) (io.ReadCloser, error) {
	return c.request(ctx, http.MethodGet, upscalePath(id)+"/content", nil)
}

// DeleteUpscale cancels a running upscale or discards a finished one's result.
func (c *Client) DeleteUpscale(ctx context.Context, id string) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	body, err := c.request(ctx, http.MethodDelete, upscalePath(id), nil)
	var response *HTTPError
	if errors.As(err, &response) && response.Status == http.StatusNotFound {
		return nil
	}
	if err != nil {
		return err
	}
	return body.Close()
}

func upscalePath(id string) string { return "/v1/upscales/" + url.PathEscape(id) }
