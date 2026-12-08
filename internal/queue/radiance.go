package queue

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type imageProvider struct{ client *radiance.Client }

type videoProvider struct {
	client   *radiance.Client
	interval time.Duration
}

func RadianceProviders(client *radiance.Client, videoInterval time.Duration) map[string]Provider {
	return map[string]Provider{
		"image": imageProvider{client},
		"video": videoProvider{client, videoInterval},
	}
}

// poolMember names a pool's -refs member in a request with 4 or more reference pictures. It is a
// workaround for Radiance routing such a request to the pool's -1card member, which fails; remove
// it when Radiance fixes that.
func (p imageProvider) poolMember(ctx context.Context, model string, request map[string]json.RawMessage) error {
	var images []json.RawMessage
	_ = json.Unmarshal(request["images"], &images)
	if len(images) < MaxReferences {
		return nil
	}
	raw, err := p.client.Models(ctx)
	if err != nil {
		return err
	}
	var catalogue struct{ Data []radiance.Model }
	if err := json.Unmarshal(raw, &catalogue); err != nil {
		return err
	}
	for _, card := range catalogue.Data {
		if member := model + "-refs"; card.ID == model && slices.Contains(card.Pool, member) {
			request["model"], err = json.Marshal(member)
			return err
		}
	}
	return nil
}

func (p imageProvider) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
	if err != nil {
		return err
	}
	endpoint := "generations"
	if _, ok := request["images"]; ok {
		endpoint = "edits"
	} else if _, ok := request["image"]; ok {
		endpoint = "edits"
	}
	request["stream"] = json.RawMessage("true")
	if _, ok := request["partial_images"]; !ok {
		request["partial_images"] = json.RawMessage("3")
	}
	delete(request, "response_format")
	if err := p.poolMember(ctx, job.Model, request); err != nil {
		return err
	}
	n := 1
	previews := 3
	_ = json.Unmarshal(request["n"], &n)
	_ = json.Unmarshal(request["partial_images"], &previews)
	var seed *uint64
	_ = json.Unmarshal(request["seed"], &seed)
	// Radiance renders a request's images together, so each goes on its own, one after another,
	// and shows its previews while it renders.
	request["n"] = json.RawMessage("1")
	reporter.Submitted()
	for index := range n {
		if seed != nil {
			request["seed"], _ = json.Marshal(*seed + uint64(index))
		}
		body, err := json.Marshal(upstream(request))
		if err != nil {
			return err
		}
		if err := p.image(ctx, job, endpoint, body, request, reporter, index, n, previews); err != nil {
			return err
		}
	}
	return nil
}

// image streams one image of a job's n, at index, and saves it.
func (p imageProvider) image(ctx context.Context, job store.Job, endpoint string, body []byte, request map[string]json.RawMessage,
	reporter *Reporter, index, n, previews int) error {
	for {
		saved := false
		err := p.client.Images(ctx, endpoint, body, func(image radiance.Image) error {
			mime := "image/" + image.Format
			if strings.HasSuffix(image.Type, ".partial_image") {
				data, err := base64.StdEncoding.DecodeString(image.Base64)
				if err != nil {
					return err
				}
				reporter.Partial(index, image.Step, Preview{MIME: mime, Data: data})
				// Radiance counts previews per image, starting at one.
				return reporter.Progress(100 * (index*(previews+1) + image.Step) / max(1, n*(previews+1)))
			}
			if saved {
				return errors.New("Radiance repeated a completed image")
			}
			record, err := result(job, request, "image", mime, image.Size, 0, image.Seed, image.Served)
			if err != nil {
				return err
			}
			saved = true
			if err := reporter.Save(ctx, media.Input{
				Record: record, Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(image.Base64))),
			}); err != nil {
				return err
			}
			return reporter.Progress(100 * (index + 1) / max(1, n))
		})
		// A request Radiance couldn't take yet goes again, unless its image was already saved.
		delay, again := radiance.Again(err)
		if !again || saved {
			if err == nil && !saved {
				return errors.New("Radiance image stream ended without the image")
			}
			return err
		}
		if err := wait(ctx, delay); err != nil {
			return err
		}
	}
}

func (imageProvider) Cancel(context.Context, store.Job) error { return nil }

func (p videoProvider) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
	if err != nil {
		return err
	}
	submit := submitVideo(ctx, reporter, func(ctx context.Context) (radiance.Video, error) {
		return p.client.StartVideo(ctx, upstream(request))
	})
	id := job.RadianceID
	if id == "" {
		if id, err = submit(); err != nil {
			return err
		}
	}
	return followVideo(ctx, p.client, p.interval, id, submit, reporter, func(video radiance.Video) (store.Media, error) {
		duration, _ := strconv.ParseFloat(video.Seconds, 64)
		return result(job, request, "video", "video/mp4", video.Size, duration, video.Seed, "")
	})
}

// submitVideo is a video job's submit, which tries again while Radiance is loading or unreachable.
func submitVideo(ctx context.Context, reporter *Reporter, start func(context.Context) (radiance.Video, error)) func() (string, error) {
	return func() (string, error) {
		for {
			id, err := reporter.Submit(func(ctx context.Context) (string, error) {
				video, err := start(ctx)
				if err == nil && video.ID == "" {
					err = errors.New("Radiance returned no video job ID")
				}
				return video.ID, err
			})
			delay, again := radiance.Again(err)
			if !again {
				return id, err
			}
			if err := wait(ctx, delay); err != nil {
				return "", err
			}
		}
	}
}

// followVideo polls Radiance's video job id, reporting its progress, until it saves the finished
// clip as record describes it.
func followVideo(ctx context.Context, client *radiance.Client, interval time.Duration, id string, submit func() (string, error),
	reporter *Reporter, record func(radiance.Video) (store.Media, error)) error {
	for {
		video, err := client.Video(ctx, id)
		var response *radiance.HTTPError
		switch {
		// Radiance forgets its video jobs when it restarts, so a lost one is submitted again, once.
		case errors.As(err, &response) && response.Status == http.StatusNotFound:
			again, claimErr := reporter.Resubmit()
			if claimErr != nil {
				return claimErr
			}
			if !again {
				return fmt.Errorf("Radiance lost this video again after Studio sent it once more: %w", err)
			}
			if id, err = submit(); err != nil {
				return err
			}
			continue
		case err != nil && !radiance.Temporary(err):
			return err
		case err == nil:
			switch video.Status {
			case "failed":
				return fmt.Errorf("Radiance video failed: %s", video.Error.Message)
			case "completed":
				saved, err := record(video)
				if err != nil {
					return err
				}
				body, err := client.VideoContent(ctx, id)
				if err == nil {
					return reporter.Save(ctx, media.Input{Record: saved, Body: body})
				}
				if !radiance.Temporary(err) {
					return err
				}
			case "queued":
			case "in_progress":
				progress := video.Progress
				if video.StepsTotal > 0 {
					progress = 100 * video.StepsDone / video.StepsTotal
				}
				if err := reporter.Progress(progress); err != nil {
					return err
				}
			default:
				return fmt.Errorf("Radiance returned an unknown video status %q", video.Status)
			}
		}
		if err := wait(ctx, interval); err != nil {
			return err
		}
	}
}

func (p videoProvider) Cancel(ctx context.Context, job store.Job) error {
	return p.client.CancelVideo(ctx, job.RadianceID)
}

// upstream is a request without the fields Studio records only for itself, such as the trigger
// words chosen for its LoRAs, which Library adds to the prompt, and the references it sends as
// images.
func upstream(request map[string]json.RawMessage) map[string]json.RawMessage {
	sent := maps.Clone(request)
	for _, key := range []string{"fallbackFrom", "loraTriggers", "referenceIds", "referenceRoles"} {
		delete(sent, key)
	}
	return sent
}

func parameters(job store.Job) (map[string]json.RawMessage, error) {
	var request map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &request); err != nil {
		return nil, err
	}
	if request == nil {
		request = make(map[string]json.RawMessage)
	}
	model, err := json.Marshal(job.Model)
	request["model"] = model
	return request, err
}

func result(job store.Job, request map[string]json.RawMessage, kind, mime, size string, duration float64, seed *uint64, served string) (store.Media, error) {
	params := make(map[string]json.RawMessage, len(request))
	for key, value := range request {
		switch {
		case radiance.FilePart(key):
		case key == "image", key == "images", key == "mask", key == "input_reference", key == "task", key == "conditions",
			key == "guide_frame", key == "stream", key == "partial_images":
		default:
			params[key] = value
		}
	}
	if seed != nil {
		params["seed"] = json.RawMessage(strconv.FormatUint(*seed, 10))
	}
	if served != "" && served != job.Model {
		params["served"], _ = json.Marshal(served)
	}
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	data, err := json.Marshal(params)
	width, height := radiance.Size(size)
	return store.Media{
		AccountID: job.AccountID, Kind: kind, MIME: mime, Width: width, Height: height,
		Duration: duration, Prompt: prompt, Model: job.Model, Params: data,
		ParentID: job.ParentID,
	}, err
}
