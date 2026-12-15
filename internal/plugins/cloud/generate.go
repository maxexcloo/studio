package cloud

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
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

func (p provider) Run(ctx context.Context, j store.Job, r *queue.Reporter) error {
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
	args := in.request
	if strings.TrimSpace(args.Prompt) == "" {
		return errors.New("A cloud generation prompt is required")
	}
	// Near the end of Grok's week, work Studio chose for the account (Dream, chats, MCP) runs locally,
	// leaving what remains for work a person picks Grok for in the composer.
	if j.RadianceID == "" && j.Origin != store.OriginComposer && p.grok.held(ctx) {
		if moved, err := r.Fallback(ctx, j, "credits"); moved || err != nil {
			return errors.Join(err, p.refund(ctx, j))
		}
	}
	args.Model = j.Model
	if !capabilities(p.kind, j.Model).Audio {
		args.GenerateAudio = nil
	}
	width, height := radiance.Size(args.Size)
	if (p.kind == "video" || args.Model == "grok-imagine-image-2.0") && width > 0 && height > 0 && args.Aspect == "" {
		divisor := gcd(width, height)
		args.Aspect = strconv.Itoa(width/divisor) + ":" + strconv.Itoa(height/divisor)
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
	m := store.Media{Kind: p.kind, Prompt: args.Prompt, Model: j.Model, Settings: store.SettingsOf(j.Request, j.References, nil), Width: width,
		Height: height, Duration: args.Duration}
	if p.kind == "video" {
		args.Size = ""
		// A video from its first picture alone takes that picture's shape.
		if args.Image != nil && args.LastFrame == nil {
			args.Aspect = ""
		}
		return p.video(ctx, j, args, m, r)
	}
	if args.Model == "grok-imagine-image-2.0" {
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
	if err := p.client.JSON(ctx, "POST", path, body, &response); err != nil {
		return p.rerun(ctx, j, r, err)
	}
	if len(response.Data) != 1 {
		return errors.New("Cloud provider returned an unexpected image count")
	}
	result := response.Data[0]
	var content io.ReadCloser
	if result.Base64 != "" {
		content = io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(result.Base64)))
	} else {
		content, err = p.client.Download(ctx, result.URL, p.hosts)
		if err != nil {
			return err
		}
	}
	reader := bufio.NewReader(content)
	head, _ := reader.Peek(512)
	m.MIME = http.DetectContentType(head)
	if !strings.HasPrefix(m.MIME, "image/") {
		content.Close()
		return errors.New("Cloud provider did not return an image")
	}
	return r.Save(ctx, media.Input{Record: m, Body: struct {
		io.Reader
		io.Closer
	}{reader, content}})
}

func (p provider) video(ctx context.Context, j store.Job, args request, m store.Media, r *queue.Reporter) error {
	id := j.RadianceID
	if id == "" {
		body, err := json.Marshal(args)
		if err != nil {
			return err
		}
		id, err = r.Submit(func(ctx context.Context) (string, error) {
			var response struct {
				RequestID string `json:"request_id"`
				ID        string `json:"id"`
			}
			err := p.client.JSON(ctx, "POST", "/v1/videos/generations", body, &response)
			if response.RequestID == "" {
				response.RequestID = response.ID
			}
			if err == nil && response.RequestID == "" {
				err = errors.New("Cloud provider returned no video job ID")
			}
			return response.RequestID, err
		})
		if err != nil {
			return p.rerun(ctx, j, r, err)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		var response struct {
			Status    string
			Progress  int
			Video     struct{ URL string }
			VideoURL  string `json:"video_url"`
			OutputURL string `json:"output_url"`
		}
		err := p.client.JSON(ctx, "GET", "/v1/videos/"+url.PathEscape(id), nil, &response)
		if err != nil {
			var upstream *remote.Error
			if errors.As(err, &upstream) && upstream.Status < 500 && upstream.Status != 429 {
				return err
			}
		} else {
			switch response.Status {
			case "done", "completed", "succeeded":
				asset := response.Video.URL
				if asset == "" {
					asset = response.VideoURL
				}
				if asset == "" {
					asset = response.OutputURL
				}
				content, err := p.client.Download(ctx, asset, p.hosts)
				if err != nil {
					return err
				}
				m.MIME = "video/mp4"
				return r.Save(ctx, media.Input{Record: m, Body: content})
			case "failed", "error", "expired", "cancelled", "canceled":
				return fmt.Errorf("cloud video ended with status %s", response.Status)
			case "pending", "queued", "running", "in_progress", "processing":
				if err := r.Progress(response.Progress); err != nil {
					return err
				}
			default:
				return errors.New("Cloud provider returned an unknown video status")
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func (p provider) Cancel(ctx context.Context, j store.Job) error {
	err := p.client.JSON(ctx, "DELETE", "/v1/videos/"+url.PathEscape(j.RadianceID), nil, nil)
	var upstream *remote.Error
	if errors.As(err, &upstream) && (upstream.Status == 404 || upstream.Status == 409) {
		return nil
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
		return nil, fmt.Errorf("Studio could not read a reference: %w", err)
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
		return nil, err
	}
	return &picture{URL: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(out.Bytes())}, nil
}

func gcd(a, b int) int {
	for b != 0 {
		a, b = b, a%b
	}
	return a
}
