package radiance

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"slices"
	"strings"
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
	// StepsDone and StepsTotal count a job's steps, which a clip upscale reports instead of progress.
	StepsDone  int `json:"steps_done"`
	StepsTotal int `json:"steps_total"`
	// Phase is what an in-progress video is doing: "sampling", "decoding" or "encoding".
	Phase string `json:"phase"`
}

// Failure is why a failed video failed, with the HTTP status Radiance gives the like refusal: an
// invalid request is a 400, a model stopping under it a 503 and any other a 500.
func (v Video) Failure() error {
	status := http.StatusInternalServerError
	switch {
	case v.Error.Code == "invalid_request":
		status = http.StatusBadRequest
	case v.Error.Code == "cancelled" && strings.Contains(v.Error.Message, "stopping"):
		status = http.StatusServiceUnavailable
	}
	return &HTTPError{Status: status, Message: v.Error.Message, Code: v.Error.Code}
}

// StartVideo queues a video. Radiance reads keyframes and reference media only as file parts, so
// a request carrying them (FilePart, as data URLs) goes as a multipart form and any other as JSON.
// Radiance answers once the model has loaded, which can wait behind other work on its GPUs, so
// the call waits as long as ctx allows. A size goes as framed says, whoever asked for it.
func (c *Client) StartVideo(ctx context.Context, request map[string]json.RawMessage) (Video, error) {
	ctx = context.WithValue(ctx, patientKey{}, true)
	request = framed(request)
	var v Video
	if !slices.ContainsFunc(slices.Collect(maps.Keys(request)), FilePart) {
		payload, err := json.Marshal(request)
		if err != nil {
			return v, err
		}
		return v, c.json(ctx, http.MethodPost, "/v1/videos", payload, &v)
	}
	payload, contentType, err := videoForm(request)
	if err != nil {
		return v, err
	}
	body, err := c.send(ctx, http.MethodPost, "/v1/videos", contentType, payload)
	return v, decodeBody(body, err, &v)
}

// framed is a video request with its size as a target of the same shape and short side. A video
// model takes only sizes in steps its card doesn't state, and refuses the rest; from a target it
// rounds to its own nearest size, at most its largest. A size it does make comes back as it was.
func framed(request map[string]json.RawMessage) map[string]json.RawMessage {
	var size string
	_ = json.Unmarshal(request["size"], &size)
	width, height := Size(size)
	if width <= 0 || height <= 0 {
		return request
	}
	target := map[string]json.RawMessage{}
	_ = json.Unmarshal(request["target"], &target)
	if target == nil || target["aspect_ratio"] != nil || target["short_edge"] != nil {
		// Radiance refuses a clip framed twice.
		return request
	}
	target["aspect_ratio"], _ = json.Marshal(Aspect(width, height))
	target["short_edge"], _ = json.Marshal(min(width, height))
	sent := maps.Clone(request)
	delete(sent, "size")
	sent["target"], _ = json.Marshal(target)
	return sent
}

// Aspect is a shape as Radiance's w:h, in lowest terms.
func Aspect(width, height int) string {
	d := width
	for r := height; r != 0; d, r = r, d%r {
	}
	return fmt.Sprintf("%d:%d", width/d, height/d)
}

// FilePart reports whether a video request field is one Radiance reads only as a file part.
func FilePart(field string) bool {
	return field == "first_frame" || field == "last_frame" || field == "guide_audio" || strings.HasPrefix(field, "ref_image_") ||
		strings.HasPrefix(field, "ref_video_") || strings.HasPrefix(field, "ref_audio_")
}

// videoForm encodes a video request as a multipart form: file parts from their data URLs and the
// other fields as text, JSON values other than strings as their JSON.
func videoForm(request map[string]json.RawMessage) ([]byte, string, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for _, field := range slices.Sorted(maps.Keys(request)) {
		raw := request[field]
		if string(raw) == "null" {
			continue
		}
		var text string
		if json.Unmarshal(raw, &text) != nil {
			text = string(raw)
		}
		if !FilePart(field) {
			if err := form.WriteField(field, text); err != nil {
				return nil, "", err
			}
			continue
		}
		mime, data, ok := strings.Cut(strings.TrimPrefix(text, "data:"), ";base64,")
		decoded, err := base64.StdEncoding.DecodeString(data)
		if !strings.HasPrefix(text, "data:") || !ok || err != nil {
			return nil, "", fmt.Errorf("the %s reference is not a base64 data URL", field)
		}
		header := textproto.MIMEHeader{}
		header.Set("Content-Disposition", multipart.FileContentDisposition(field, field))
		header.Set("Content-Type", mime)
		part, err := form.CreatePart(header)
		if err == nil {
			_, err = part.Write(decoded)
		}
		if err != nil {
			return nil, "", err
		}
	}
	if err := form.Close(); err != nil {
		return nil, "", err
	}
	return body.Bytes(), form.FormDataContentType(), nil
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
	if id == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	body, err := c.request(ctx, http.MethodDelete, videoPath(id), nil)
	if response, ok := errors.AsType[*HTTPError](err); ok && (response.Status == http.StatusNotFound || response.Status == http.StatusConflict || response.Status == http.StatusGone) {
		return nil
	}
	if err != nil {
		return err
	}
	return body.Close()
}

func videoPath(id string) string { return "/v1/videos/" + url.PathEscape(id) }
