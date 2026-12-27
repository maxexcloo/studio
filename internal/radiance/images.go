package radiance

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

type Image struct {
	Type   string  `json:"type"`
	Base64 string  `json:"b64_json"`
	Format string  `json:"output_format"`
	Size   string  `json:"size"`
	Index  int     `json:"index"`
	Step   int     `json:"partial_image_index"`
	Seed   *uint64 `json:"seed"`
	// Served is the pool member that ran the image, when the request named a pool.
	Served string `json:"model"`
}

type startedKey struct{}

// WithStarted has image streaming calls made with ctx call fn as soon as Radiance accepts the
// request (HTTP 200 stream headers), so jobs without partial previews still report as running.
func WithStarted(ctx context.Context, fn func()) context.Context {
	return context.WithValue(ctx, startedKey{}, fn)
}

// Images streams an image request's events to receive. Radiance answers once the request is in
// its model's queue, which can wait for a LoRA slot, so the call waits as long as ctx allows.
func (c *Client) Images(ctx context.Context, path string, request []byte, receive func(Image) error) error {
	body, err := c.request(context.WithValue(ctx, patientKey{}, true), http.MethodPost, "/v1/images/"+path, request)
	if err != nil {
		return err
	}
	defer body.Close()
	if started, _ := ctx.Value(startedKey{}).(func()); started != nil {
		started()
	}
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 16<<10), 64<<20)
	var data strings.Builder
	loading := Loading(ctx)
	for scanner.Scan() {
		line := scanner.Text()
		if model, ok := strings.CutPrefix(line, ": loading model "); ok && loading != nil {
			loading(model)
			loading = nil
		}
		if value, ok := strings.CutPrefix(line, "data:"); ok {
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(value, " "))
			if data.Len() > 64<<20 {
				return errors.New("Radiance image event exceeds 64 MiB")
			}
			continue
		}
		if line != "" || data.Len() == 0 {
			continue
		}
		raw := data.String()
		data.Reset()
		if raw == "[DONE]" {
			return nil
		}
		var image struct {
			Image
			errorBody
		}
		if err := json.Unmarshal([]byte(raw), &image); err != nil {
			return err
		}
		if image.Type == "error" || image.Error.Message != "" {
			return streamError(image.errorBody)
		}
		if strings.HasSuffix(image.Type, ".partial_image") || strings.HasSuffix(image.Type, ".completed") {
			if image.Base64 == "" {
				return errors.New("Radiance image event has no image")
			}
			if err := receive(image.Image); err != nil {
				return err
			}
		}
	}
	return scanner.Err()
}

// streamError is an error event as the refusal it reports, with the HTTP status Radiance gives
// that refusal outside a stream, so it is retried as the refusal would be: a load failure or host
// memory pressure refusal that may pass is a 503, the others a 500.
func streamError(body errorBody) error {
	switch body.Error.Code {
	case "insufficient_memory", "load_failed", "load_timeout":
		return &HTTPError{Status: http.StatusServiceUnavailable, Message: body.Error.Message, Code: body.Error.Code}
	}
	if body.Error.Type == "server_error" &&
		(strings.Contains(body.Error.Message, "--host-headroom-mib") || strings.Contains(body.Error.Message, "of memory is available")) {
		return &HTTPError{Status: http.StatusServiceUnavailable, Message: body.Error.Message, Code: "insufficient_memory"}
	}
	statuses := map[string]int{
		"invalid_request_error": http.StatusBadRequest, "not_found_error": http.StatusNotFound,
		"rate_limit_error": http.StatusTooManyRequests, "not_implemented_error": http.StatusNotImplemented,
	}
	return &HTTPError{Status: cmp.Or(statuses[body.Error.Type], http.StatusInternalServerError), Message: body.Error.Message, Code: body.Error.Code}
}
