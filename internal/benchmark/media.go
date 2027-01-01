package benchmark

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// mediaPrompt is what a media test asks every model for.
const mediaPrompt = "A red apple on a wooden table, soft daylight"

// videoPoll is how often a media test asks Radiance how its video is going.
var videoPoll = 2 * time.Second

// media asks Radiance for one image or video from the model at its card's defaults and keeps
// nothing of it: Studio's queue, galleries and files never see the result.
func (r *Runner) media(ctx context.Context, id string) (statistics.Measured, error) {
	model, before, unpin := r.hold(ctx, id)
	defer unpin()
	made, err := r.make(ctx, model, id, mediaPrompt, nil)
	if err != nil {
		return statistics.Measured{}, err
	}
	measured := statistics.Measured{Seconds: made.took, Bytes: int64(len(made.data))}
	// Radiance times its own loads; one this run caused is taken out of the run's time.
	if before.ID != "" && before.State != "resident" {
		if load := r.measured(ctx, radiance.FleetModel{ID: before.ID}).LoadSeconds; load > 0 && load < measured.Seconds {
			measured.LoadSeconds, measured.Seconds = load, measured.Seconds-load
		}
	}
	return measured, nil
}

// output is an image or video Radiance made: its size such as "1024x1024", a video's length and the
// time it took, both in seconds.
type output struct {
	data   []byte
	size   string
	length float64
	took   float64
}

// make asks the model for one image or video of prompt at its card's defaults, from a seed of its own
// choice where seed is nil.
func (r *Runner) make(ctx context.Context, model radiance.Model, id, prompt string, seed json.RawMessage) (output, error) {
	request := map[string]json.RawMessage{}
	if seed != nil {
		request["seed"] = seed
	}
	request["model"], _ = json.Marshal(id)
	request["prompt"], _ = json.Marshal(prompt)
	start := time.Now()
	ask := r.image
	if model.Capabilities.Video {
		ask = r.video
	}
	made, err := ask(ctx, request)
	made.took = time.Since(start).Seconds()
	return made, err
}

func (r *Runner) image(ctx context.Context, request map[string]json.RawMessage) (output, error) {
	request["n"], request["stream"], request["partial_images"] = json.RawMessage("1"), json.RawMessage("true"), json.RawMessage("0")
	body, err := json.Marshal(request)
	if err != nil {
		return output{}, err
	}
	var made output
	err = r.radiance.Images(ctx, "generations", body, func(image radiance.Image) (err error) {
		made.size = image.Size
		made.data, err = base64.StdEncoding.DecodeString(image.Base64)
		return err
	})
	if err == nil && len(made.data) == 0 {
		err = errors.New("Radiance answered without an image")
	}
	return made, err
}

func (r *Runner) video(ctx context.Context, request map[string]json.RawMessage) (output, error) {
	video, err := r.radiance.StartVideo(ctx, request)
	if err != nil {
		return output{}, err
	}
	// Radiance's copy goes whether the test ends, fails or is stopped.
	defer func() {
		if err := r.radiance.CancelVideo(context.WithoutCancel(ctx), video.ID); err != nil {
			slog.Info("benchmark video", "video", video.ID, "error", err)
		}
	}()
	for {
		switch video.Status {
		case "completed":
			body, err := r.radiance.VideoContent(ctx, video.ID)
			if err != nil {
				return output{}, err
			}
			defer body.Close()
			made := output{size: video.Size}
			made.length, _ = strconv.ParseFloat(video.Seconds, 64)
			made.data, err = io.ReadAll(body)
			return made, err
		case "failed":
			return output{}, fmt.Errorf("Radiance video failed: %s", video.Error.Message)
		case "cancelled", "canceled":
			return output{}, errors.New("Radiance video was cancelled")
		}
		select {
		case <-ctx.Done():
			return output{}, ctx.Err()
		case <-time.After(videoPoll):
		}
		if video, err = r.radiance.Video(ctx, video.ID); err != nil {
			return output{}, err
		}
	}
}
