package provider

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/png"
	"io"
	"log/slog"
	"math"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Upscale runs upscale jobs, an image's on Radiance's /v1/images/edits and a clip's on /v1/videos,
// polled every interval; the job's model is the upscaler.
type Upscale struct {
	db       *store.Store
	files    *media.Files
	client   *radiance.Client
	interval time.Duration
}

func NewUpscale(db *store.Store, files *media.Files, client *radiance.Client, interval time.Duration) *Upscale {
	return &Upscale{db, files, client, interval}
}

// Catalogue reads the models the account may use, logging why it can't: the refusal reaches screens.
func (p *Upscale) Catalogue(ctx context.Context, a accounts.Account) ([]radiance.Model, error) {
	models, err := p.client.Catalogue(ctx, p.db.Models, a)
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("list the models that upscale", "error", err)
		}
		return nil, failures.ErrUpscaleUnavailable
	}
	return models, nil
}

// Authorize lets Check refuse a model, since it reads the model's card anyway.
func (p *Upscale) Authorize(context.Context, accounts.Account, string) error { return nil }

func (p *Upscale) Admit(context.Context, *sql.Tx, jobs.Job) error { return nil }

// Check reads an upscale's request and source and that its model can make it.
func (p *Upscale) Check(ctx context.Context, a accounts.Account, job jobs.Job, params map[string]json.RawMessage) error {
	if job.ParentID == nil {
		return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: choose the image to upscale", failures.ErrInvalidJob)}
	}
	source, err := p.db.Items.Media(ctx, a.ID, *job.ParentID)
	// A Dream result stays hidden until it is judged, yet Upscale is on its card.
	waiting := source.Origin == "dream" && source.Action != "upscale"
	if errors.Is(err, sql.ErrNoRows) || err == nil && source.Hidden && !waiting {
		return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: choose an image in your gallery to upscale", failures.ErrInvalidJob)}
	}
	if err != nil {
		return err
	}
	request, err := jobrequest.ReadUpscale(params)
	if err != nil {
		return err
	}
	models, err := p.Catalogue(ctx, a)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == job.Model && m.Capabilities.ImageUpscale })
	if i < 0 {
		return failures.FieldError{Field: "model", Err: fmt.Errorf("%w: choose a model that upscales", failures.ErrInvalidJob)}
	}
	if request.Strength != nil && !models[i].Capabilities.UpscaleStrength {
		return failures.FieldError{Field: "request.strength", Err: fmt.Errorf("%w: this upscaler doesn't take a strength", failures.ErrInvalidJob)}
	}
	if source.Kind == "video" {
		switch {
		case !capability.UpscalesVideo(models[i]):
			return failures.FieldError{Field: "model", Err: fmt.Errorf("%w: choose a model that upscales videos", failures.ErrInvalidJob)}
		case source.MIME != "video/mp4" && source.MIME != "video/quicktime":
			return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: Radiance upscales MP4 and MOV videos only", failures.ErrInvalidJob)}
		case request.Target != 0:
			return failures.FieldError{Field: "request.target", Err: fmt.Errorf("%w: a video upscale takes a scale, not a target", failures.ErrInvalidJob)}
		}
		c := models[i].Capabilities
		fps, err := p.files.FrameRate(ctx, source)
		if err != nil {
			return fmt.Errorf("Studio could not read the video's frame rate: %w", err)
		}
		width, height := request.Factor()*source.Width, request.Factor()*source.Height
		switch {
		case len(c.UpscaleScales) > 0 && !slices.Contains(c.UpscaleScales, request.Factor()):
			return failures.FieldError{Field: "request.scale", Err: fmt.Errorf("%w: this upscaler doesn't take %dx", failures.ErrInvalidJob, request.Factor())}
		case c.UpscaleMaxFrames > 0 && int(math.Round(source.Duration*fps)) > c.UpscaleMaxFrames:
			return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: this upscaler takes videos of up to %d frames, and this one has %.0f", failures.ErrInvalidJob, c.UpscaleMaxFrames, source.Duration*fps)}
		case c.UpscaleMaxClipSide > 0 && (width > c.UpscaleMaxClipSide || height > c.UpscaleMaxClipSide):
			return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: this upscaler makes videos up to %d px a side, and this one would be %dx%d", failures.ErrInvalidJob, c.UpscaleMaxClipSide, width, height)}
		case c.UpscaleClipMultiple > 0 && (width%c.UpscaleClipMultiple != 0 || height%c.UpscaleClipMultiple != 0):
			return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: this upscaler makes videos whose sides are multiples of %d, and this one would be %dx%d", failures.ErrInvalidJob, c.UpscaleClipMultiple, width, height)}
		}
		return nil
	}
	if source.Kind != "image" {
		return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: upscaling takes images and videos only", failures.ErrInvalidJob)}
	}
	width, height := upscaleSize(source, request)
	scale := upscaleScale(source, width, height)
	switch {
	case request.Target != 0 && request.Target <= max(source.Width, source.Height):
		return failures.FieldError{Field: "request.target", Err: fmt.Errorf("%w: the image is already %d px on its long side", failures.ErrInvalidJob, max(source.Width, source.Height))}
	case !slices.Contains(models[i].Capabilities.UpscaleScales, scale):
		return failures.FieldError{Field: "request.target", Err: fmt.Errorf("%w: this upscaler can't enlarge this image to %dx%d", failures.ErrInvalidJob, width, height)}
	}
	return nil
}

// upscaleScale is the factor Radiance restores at before resizing to width x height: the smallest of
// 1, 2 and 4 that covers it, or 0 when none does.
func upscaleScale(source items.Media, width, height int) int {
	for _, scale := range []int{1, 2, 4} {
		if scale*source.Width >= width && scale*source.Height >= height {
			return scale
		}
	}
	return 0
}

// upscaleSize is the size an upscale makes: the target long side at the source's aspect ratio,
// or the source at its scale without one.
func upscaleSize(source items.Media, request jobrequest.Upscale) (int, int) {
	w, h, target := max(1, source.Width), max(1, source.Height), request.Target
	switch {
	case target == 0:
		return request.Factor() * w, request.Factor() * h
	case w >= h:
		return target, max(1, int(math.Round(float64(target*h)/float64(w))))
	default:
		return max(1, int(math.Round(float64(target*w)/float64(h)))), target
	}
}

// upscaleFactor is how many times the source Radiance resizes to: the target over the long side,
// or the scale without a target.
func upscaleFactor(source items.Media, request jobrequest.Upscale) float64 {
	if request.Target == 0 {
		return float64(request.Factor())
	}
	return float64(request.Target) / float64(max(1, source.Width, source.Height))
}

func (p *Upscale) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	if job.Background() {
		ctx = radiance.WithBackground(ctx)
	}
	request, err := jobrequest.ReadUpscale(jobrequest.Params(job.Request))
	if err != nil {
		return err
	}
	if job.ParentID == nil {
		return failures.Permanent{Err: failures.Reason{Text: "The upscale has no source image"}}
	}
	source, err := p.db.Items.Media(ctx, job.AccountID, *job.ParentID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return failures.Permanent{Err: failures.Reason{Text: "The upscale's source is no longer in the gallery", Err: err}}
		}
		return err
	}
	if source.Kind == "video" && job.RadianceID != "" {
		return p.upscaleVideo(ctx, job, source, request, reporter)
	}
	// A job queued before a release, or before Radiance changed its fleet, is checked again, so
	// only a model that upscales is ever asked.
	account, err := p.db.Accounts.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return err
	}
	if err := p.Check(ctx, account, job, jobrequest.Params(job.Request)); err != nil {
		return err
	}
	if source.Kind == "video" {
		return p.upscaleVideo(ctx, job, source, request, reporter)
	}
	png, err := p.files.PNG(ctx, source, 0)
	if err != nil {
		return failures.Permanent{Err: failures.Reason{Text: "Studio could not read the image to upscale", Err: err}}
	}
	width, height := upscaleSize(source, request)
	// Radiance answers only once the image is done, so the job reports no progress until then,
	// and cancelling it closes the request.
	reporter.Submitted()
	data, err := p.client.UpscaleImage(ctx, job.Model, png, upscaleScale(source, width, height), upscaleFactor(source, request), request.Strength)
	if err != nil {
		return fmt.Errorf("Upscale failed: %w", err)
	}
	size, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "png" {
		return errors.New("Radiance returned no PNG upscale")
	}
	return reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(data)), Record: items.Media{
		AccountID: job.AccountID, Kind: "image", MIME: "image/png", Width: size.Width, Height: size.Height,
		Prompt: source.Prompt, Model: source.Model, Settings: source.Settings,
	}})
}

// upscaleVideo queues a clip's upscale on Radiance, or follows the one already queued, as any video
// job.
func (p *Upscale) upscaleVideo(ctx context.Context, job jobs.Job, source items.Media, request jobrequest.Upscale, reporter *queue.Reporter) error {
	reason := fleet.HoldReason(p.client, p.db.Models, job.Model)
	submit := submitVideo(ctx, reporter, reason, func(ctx context.Context) (radiance.Video, error) {
		clip, err := p.files.Open(source, false)
		if err != nil {
			return radiance.Video{}, failures.Permanent{Err: failures.Reason{Text: "Studio could not read the video to upscale", Err: err}}
		}
		defer clip.Close()
		return p.client.StartVideoUpscale(ctx, job.Model, clip, source.MIME, request.Factor(), request.Strength)
	})
	id := job.RadianceID
	if id == "" {
		var err error
		if id, err = submit(); err != nil {
			return fmt.Errorf("Upscale failed: %w", err)
		}
	}
	return followVideo(ctx, p.client, p.interval, id, submit, reporter, reason, func(video radiance.Video) (items.Media, error) {
		width, height := radiance.Size(video.Size)
		duration, _ := strconv.ParseFloat(video.Seconds, 64)
		return items.Media{
			AccountID: job.AccountID, Kind: "video", MIME: "video/mp4", Width: width, Height: height,
			Duration: cmp.Or(duration, source.Duration), Prompt: source.Prompt, Model: source.Model, Settings: source.Settings,
		}, nil
	})
}

// Cancel stops a clip's upscale on Radiance; an image's closes with its request.
func (p *Upscale) Cancel(ctx context.Context, job jobs.Job) error {
	if job.RadianceID == "" {
		return nil
	}
	return p.client.CancelVideo(ctx, job.RadianceID)
}
