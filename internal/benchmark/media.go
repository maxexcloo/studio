package benchmark

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// mediaPrompt is what a media test asks every model for.
const mediaPrompt = "A red apple on a wooden table, soft daylight"

// videoPoll is how often a media test asks Radiance how its video is going.
var videoPoll = 2 * time.Second

// media asks Radiance for one image or video from the model at its card's defaults and keeps
// nothing of it: Studio's queue, galleries and files never see the result.
func (r *Runner) media(ctx context.Context, id string) (Measured, error) {
	model, before, unpin := r.hold(ctx, id)
	defer unpin()
	request := map[string]json.RawMessage{}
	request["model"], _ = json.Marshal(id)
	request["prompt"], _ = json.Marshal(mediaPrompt)
	start := time.Now()
	var size int64
	var err error
	if model.Capabilities.Video {
		size, err = r.video(ctx, request)
	} else {
		size, err = r.image(ctx, request)
	}
	if err != nil {
		return Measured{}, err
	}
	measured := Measured{Seconds: time.Since(start).Seconds(), Bytes: size}
	// Radiance times its own loads; one this run caused is taken out of the run's time.
	if before.ID != "" && before.State != "resident" {
		if fleet, err := r.radiance.FleetLoad(ctx); err == nil {
			if i := slices.IndexFunc(fleet.Models, func(m radiance.FleetModel) bool { return m.ID == before.ID }); i >= 0 {
				if load := fleet.Models[i].LoadSeconds; load > 0 && load < measured.Seconds {
					measured.LoadSeconds, measured.Seconds = load, measured.Seconds-load
				}
			}
		}
	}
	return measured, nil
}

func (r *Runner) image(ctx context.Context, request map[string]json.RawMessage) (int64, error) {
	request["n"], request["stream"], request["partial_images"] = json.RawMessage("1"), json.RawMessage("true"), json.RawMessage("0")
	body, err := json.Marshal(request)
	if err != nil {
		return 0, err
	}
	var size int64
	err = r.radiance.Images(ctx, "generations", body, func(image radiance.Image) error {
		size = int64(base64.StdEncoding.DecodedLen(len(image.Base64)))
		return nil
	})
	if err == nil && size == 0 {
		err = errors.New("Radiance answered without an image")
	}
	return size, err
}

func (r *Runner) video(ctx context.Context, request map[string]json.RawMessage) (int64, error) {
	video, err := r.radiance.StartVideo(ctx, request)
	if err != nil {
		return 0, err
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
				return 0, err
			}
			defer body.Close()
			return io.Copy(io.Discard, body)
		case "failed":
			return 0, fmt.Errorf("Radiance video failed: %s", video.Error.Message)
		}
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-time.After(videoPoll):
		}
		if video, err = r.radiance.Video(ctx, video.ID); err != nil {
			return 0, err
		}
	}
}
