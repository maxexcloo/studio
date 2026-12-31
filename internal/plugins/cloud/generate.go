package cloud

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

type request struct {
	Model          string  `json:"model"`
	Prompt         string  `json:"prompt"`
	Size           string  `json:"size,omitempty"`
	Aspect         string  `json:"aspect_ratio,omitempty"`
	Duration       float64 `json:"duration,omitempty"`
	Resolution     string  `json:"resolution,omitempty"`
	Quality        string  `json:"quality,omitempty"`
	ResponseFormat string  `json:"response_format,omitempty"`
	// GenerateAudio false makes a video model that makes sound silent.
	GenerateAudio *bool `json:"generate_audio,omitempty"`
	// Image is the picture an image edits or a video starts from, and LastFrame the one a video ends on.
	Image     *picture `json:"image,omitempty"`
	LastFrame *picture `json:"last_frame,omitempty"`
}

type picture struct {
	Type string `json:"type,omitempty"`
	URL  string `json:"url"`
}

// Run makes a job's result.
func (p provider) Run(ctx context.Context, j jobs.Job, r *queue.Reporter) error {
	// The queue sends references as Radiance takes them: an edit's images and a video's first and
	// last frames, as PNG data URLs.
	var in struct {
		request
		Images []struct {
			URL string `json:"image_url"`
		} `json:"images"`
		First string `json:"first_frame"`
		Last  string `json:"last_frame"`
	}
	if err := json.Unmarshal(j.Request, &in); err != nil {
		return err
	}
	args, card := in.request, p.card(ctx, p.kind, j.Model)
	if strings.TrimSpace(args.Prompt) == "" {
		return errors.New("A cloud generation prompt is required")
	}
	// Near the end of the provider's week, limited work runs locally, leaving what remains for work a
	// person picks its models for.
	if j.RadianceID == "" && limited(j) && card.Quota == grokQuota && p.grok.held(ctx) {
		if moved, err := r.Fallback(ctx, j, "credits"); moved || err != nil {
			return err
		}
	}
	args.Model = j.Model
	if !card.Audio {
		args.GenerateAudio = nil
	}
	// A model that lists its shapes takes one of them in place of a size, as a video always does.
	if len(card.Aspects) > 0 {
		args.Aspect = shape(card.Aspects, args.Aspect, args.Size)
	} else if p.kind == "video" && args.Aspect == "" {
		args.Aspect = shape(modelnames.CloudVideoShapes(), "", args.Size)
	}
	first := in.First
	if len(in.Images) > 0 {
		first = in.Images[0].URL
	}
	var err error
	if first != "" {
		if args.Image, err = jpegPicture(first); err != nil {
			return err
		}
	}
	if in.Last != "" {
		if args.LastFrame, err = jpegPicture(in.Last); err != nil {
			return err
		}
	}
	m := items.Media{Kind: p.kind, Prompt: args.Prompt, Model: j.Model, Settings: provenance.SettingsOf(j.Request, j.References, nil),
		Duration: args.Duration}
	if p.kind == "video" {
		args.Size = ""
		// A video from its first picture alone takes that picture's shape.
		if args.Image != nil && args.LastFrame == nil {
			args.Aspect = ""
		}
		return p.video(ctx, j, args, m, r)
	}
	if len(card.Aspects) > 0 {
		args.Size = ""
	}
	path := "/v1/images/generations"
	if args.Image != nil {
		args.Image.Type, path = "image_url", "/v1/images/edits"
	}
	args.ResponseFormat = "b64_json"
	body, err := json.Marshal(args)
	if err != nil {
		return err
	}
	var response struct {
		Data []struct {
			Base64 string `json:"b64_json"`
			URL    string
		}
	}
	r.Submitted()
	// An image comes back in the answer to its order, with no ID to follow it by.
	var sent atomic.Bool
	err = p.client.Order(ctx, path, body, func() error {
		err := r.Ordering()
		sent.Store(err == nil)
		return err
	}, &response)
	if err != nil {
		if _, refused := errors.AsType[*remote.Error](err); refused {
			r.OrderRefused()
		} else if sent.Load() {
			return failures.OrderLost(p.kind, err)
		}
		return p.rerun(ctx, j, r, err)
	}
	if len(response.Data) != 1 {
		return errors.New("Cloud provider returned an unexpected image count")
	}
	result := response.Data[0]
	save := func(open func() (io.ReadCloser, error)) error {
		content, err := open()
		if err != nil {
			return err
		}
		reader := bufio.NewReader(content)
		head, err := reader.Peek(512)
		m.MIME = http.DetectContentType(head)
		if !strings.HasPrefix(m.MIME, "image/") {
			content.Close()
			// A drop this early is the download's, to fetch again.
			if err != nil && err != io.EOF {
				return err
			}
			return failures.Reason{Text: "The cloud provider returned no image — try again"}
		}
		return r.Save(ctx, media.Input{Record: m, Body: struct {
			io.Reader
			io.Closer
		}{reader, content}})
	}
	if result.Base64 != "" {
		return save(func() (io.ReadCloser, error) {
			return io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(result.Base64))), nil
		})
	}
	return p.fetch(ctx, result.URL, args.Model, save)
}

// fetch has save keep the finished result it opens, downloading it again from the start when the
// connection drops. The result is paid for, so a failure is permanent: the queue's own retry would
// buy another.
func (p provider) fetch(ctx context.Context, asset, model string, save func(open func() (io.ReadCloser, error)) error) error {
	const failed = "The finished result could not be downloaded from the cloud provider"
	// Each download has its own time, as a save may wait for Studio's storage.
	open := func() (io.ReadCloser, error) {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		content, err := p.downloadClient().Download(ctx, asset, p.mediaHosts(p.card(ctx, p.kind, model)))
		if err != nil {
			cancel()
			if errors.Is(err, context.Canceled) {
				return nil, err
			}
			return nil, failures.Reason{Text: failed, Err: err}
		}
		return download{content, cancel}, nil
	}
	_, err := retryTransient(ctx, func() (struct{}, error) { return struct{}{}, save(open) })
	if err == nil {
		return nil
	}
	if radiance.Lost(err) || errors.Is(err, context.DeadlineExceeded) {
		slog.Warn("Cloud result download failed", "model", model, "error", err)
		// Its error names the result's signed address, which jobs don't keep.
		err = failures.Reason{Text: failed}
	}
	return failures.Permanent{Err: err}
}

// download is a result being read, whose time ends as it closes.
type download struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (d download) Close() error {
	defer d.cancel()
	return d.ReadCloser.Close()
}

func (p provider) video(ctx context.Context, j jobs.Job, args request, m items.Media, r *queue.Reporter) error {
	id := j.RadianceID
	if id == "" {
		body, err := json.Marshal(args)
		if err != nil {
			return err
		}
		var sent atomic.Bool
		id, err = r.Submit(func(ctx context.Context) (string, error) {
			var response struct {
				RequestID string `json:"request_id"`
				ID        string `json:"id"`
			}
			err := p.client.Order(ctx, "/v1/videos/generations", body, func() error {
				err := r.Ordering()
				sent.Store(err == nil)
				return err
			}, &response)
			if response.RequestID == "" {
				response.RequestID = response.ID
			}
			if err == nil && response.RequestID == "" {
				err = errors.New("Cloud provider returned no video job ID")
			}
			return response.RequestID, err
		})
		if err != nil {
			_, refused := errors.AsType[*remote.Error](err)
			_, lost := errors.AsType[*url.Error](err)
			if !refused && !lost {
				// The provider took the video, but its ID couldn't be read or saved.
				return failures.Permanent{Err: failures.Reason{Text: "The cloud provider took this video, but Studio could not follow it", Err: err}}
			}
			if lost && sent.Load() {
				return failures.OrderLost(p.kind, err)
			}
			if refused {
				r.OrderRefused()
			}
			return p.rerun(ctx, j, r, err)
		}
	}
	// Whatever stops Studio following a video that may still be rendering is permanent: the queue's
	// own retry would buy another.
	pollCtx, cancel := context.WithTimeout(ctx, videoWait)
	defer cancel()
	failing := false
	for {
		wait := videoPoll
		var response struct {
			Status    string
			Progress  int
			Video     struct{ URL string }
			VideoURL  string          `json:"video_url"`
			OutputURL string          `json:"output_url"`
			Error     json.RawMessage `json:"error"`
		}
		err := p.client.JSON(pollCtx, "GET", "/v1/videos/"+url.PathEscape(id), nil, &response)
		if err != nil {
			upstream, answered := errors.AsType[*remote.Error](err)
			if answered && upstream.Status < 500 && upstream.Status != 429 {
				if refusal(err) == queue.FallbackRefused {
					return p.rerunReason(ctx, j, r, queue.FallbackRefused, err)
				}
				return failures.Permanent{Err: userError(err)}
			}
			if answered {
				wait = max(wait, min(upstream.RetryAfter, shortRetryAfter))
			}
			if !failing && pollCtx.Err() == nil {
				slog.Warn("Cloud video can't be followed for now", "job", j.ID, "model", args.Model, "error", err)
			}
			failing = true
		} else {
			failing = false
			switch response.Status {
			case "done", "completed", "succeeded":
				asset := response.Video.URL
				if asset == "" {
					asset = response.VideoURL
				}
				if asset == "" {
					asset = response.OutputURL
				}
				m.MIME = "video/mp4"
				return p.fetch(ctx, asset, args.Model, func(open func() (io.ReadCloser, error)) error {
					return r.SaveFrom(ctx, m, open)
				})
			case "failed", "error", "expired", "cancelled", "canceled":
				detail := strings.ToLower(string(response.Error))
				failure := pollError(response.Status, response.Error)
				switch {
				case radiance.IsBillingError(0, detail, ""):
					return p.rerunReason(ctx, j, r, "quota", failure)
				case radiance.RefusesContent(detail):
					return p.rerunReason(ctx, j, r, queue.FallbackRefused, failure)
				}
				if response.Status != "failed" && response.Status != "error" {
					// One that expired or was cancelled may have been made and charged for.
					return failures.Permanent{Err: failure}
				}
				// A video the provider says failed is the queue's to retry, then to move to a local model.
				return failure
			case "pending", "queued", "running", "in_progress", "processing":
				if err := r.Progress(response.Progress); err != nil {
					return failures.Permanent{Err: err}
				}
			default:
				return failures.Permanent{Err: failures.Reason{Text: "The cloud provider sent a video status Studio doesn't know",
					Err: fmt.Errorf("unknown cloud video status %q", response.Status)}}
			}
		}
		select {
		case <-pollCtx.Done():
			if err := ctx.Err(); err != nil {
				return err
			}
			return failures.Permanent{Err: failures.Reason{Text: "The cloud provider took too long to finish this video"}}
		case <-time.After(wait):
		}
	}
}

// videoWait is how long a cloud video may take before Studio stops following it, as long as the queue
// gives Radiance's, and videoPoll how often it asks.
var (
	videoWait = 3 * time.Hour
	videoPoll = 2 * time.Second
)

func (p provider) Cancel(ctx context.Context, j jobs.Job) error {
	if p.kind != "video" || j.RadianceID == "" {
		return nil
	}
	err := p.client.JSON(ctx, "DELETE", "/v1/videos/"+url.PathEscape(j.RadianceID), nil, nil)
	if upstream, ok := errors.AsType[*remote.Error](err); ok {
		switch upstream.Status {
		case 404, 405, 409, 410, 501:
			return nil
		case 502:
			lower := strings.ToLower(upstream.Detail)
			if strings.Contains(lower, "404") || strings.Contains(lower, "not found") {
				return nil
			}
		}
	}
	return err
}

// jpegPicture sends a PNG data URL as JPEG, which keeps the request under Grok's body limit.
func jpegPicture(url string) (*picture, error) {
	data, ok := strings.CutPrefix(url, "data:image/png;base64,")
	if !ok {
		return &picture{URL: url}, nil
	}
	img, err := png.Decode(base64.NewDecoder(base64.StdEncoding, strings.NewReader(data)))
	if err != nil {
		return nil, failures.Reason{Text: "Studio could not read a reference", Err: err}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
		return nil, err
	}
	return &picture{URL: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(out.Bytes())}, nil
}

// shape is the listed aspect ratio nearest the one asked for, else nearest a size's, which Studio
// rounds to the pixels a model takes. It is empty where neither says, leaving the model to choose.
func shape(shapes []string, aspect, size string) string {
	ratio, ok := capability.Ratio(aspect)
	if !ok {
		width, height := radiance.Size(size)
		if width <= 0 || height <= 0 {
			return ""
		}
		ratio = float64(width) / float64(height)
	}
	off := func(listed string) float64 {
		r, _ := capability.Ratio(listed)
		return math.Abs(math.Log(r / ratio))
	}
	return slices.MinFunc(shapes, func(a, b string) int { return cmp.Compare(off(a), off(b)) })
}

// pollError words a failed video poll's status and error JSON, keeping the provider's own reason for
// administrators, without billing URLs.
func pollError(status string, raw json.RawMessage) error {
	var msg string
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &msg); err != nil {
			var obj struct {
				Message string `json:"message"`
				Detail  string `json:"detail"`
				Code    string `json:"code"`
				Error   struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(raw, &obj) == nil {
				for _, s := range []string{obj.Message, obj.Error.Message, obj.Detail, obj.Code} {
					if s = strings.TrimSpace(s); s != "" {
						msg = s
						break
					}
				}
			}
		}
		msg = strings.TrimSpace(msg)
	}
	detail := fmt.Errorf("cloud video ended with status %s", status)
	if safe := radiance.SafeMessage(msg); safe != "" {
		detail = fmt.Errorf("cloud video %s: %s", status, wording.Truncate(safe, 240))
	} else if msg != "" {
		slog.Warn("Cloud video failed with internal detail", "status", status, "detail", wording.Truncate(msg, 500))
	}
	switch {
	case radiance.IsBillingError(0, msg, string(raw)):
		return failures.Reason{Text: radiance.BillingErrorMessage}
	case radiance.RefusesContent(string(raw)):
		return fmt.Errorf("%w: %w", failures.ErrContent, detail)
	case status == "expired":
		return failures.Reason{Text: "The cloud provider ran out of time on this video — try again", Err: detail}
	}
	return failures.Reason{Text: "The cloud provider could not finish this video — try again or switch models", Err: detail}
}
