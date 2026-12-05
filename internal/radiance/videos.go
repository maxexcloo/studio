package radiance

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"
)

type Video struct {
	errorBody
	ID       string  `json:"id"`
	Status   string  `json:"status"`
	Progress int     `json:"progress"`
	Seconds  string  `json:"seconds"`
	Size     string  `json:"size"`
	Seed     *uint64 `json:"seed"`
}

func (c *Client) StartVideo(ctx context.Context, request []byte) (Video, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	var v Video
	err := c.json(ctx, http.MethodPost, "/v1/videos", request, &v)
	return v, err
}

func (c *Client) Video(ctx context.Context, id string) (Video, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var v Video
	err := c.json(ctx, http.MethodGet, videoPath(id), nil, &v)
	return v, err
}

func (c *Client) VideoContent(ctx context.Context, id string) (io.ReadCloser, error) {
	return c.request(ctx, http.MethodGet, videoPath(id)+"/content", nil)
}

func (c *Client) CancelVideo(ctx context.Context, id string) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	body, err := c.request(ctx, http.MethodDelete, videoPath(id), nil)
	var response *HTTPError
	if errors.As(err, &response) && (response.Status == http.StatusNotFound || response.Status == http.StatusConflict) {
		return nil
	}
	if err != nil {
		return err
	}
	return body.Close()
}

func videoPath(id string) string { return "/v1/videos/" + url.PathEscape(id) }
