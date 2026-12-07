package queue

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/png"
	"io"
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var ErrUpscaleUnavailable = errors.New("upscaling is unavailable")

// UpscaleEngine is a Radiance model that upscales, and the long sides it can reach.
type UpscaleEngine struct {
	ID      string `json:"id"`
	Targets []int  `json:"targets"`
}

// UpscaleOptions are the models an account can upscale with; none while Radiance serves none.
type UpscaleOptions struct {
	Engines []UpscaleEngine `json:"engines"`
}

var upscaleTargets = []int{2048, 4096}

// upscaleInput is an upscale job's request; the job's parentId is the image it upscales.
type upscaleInput struct {
	// Target is the long side to reach, one of upscaleTargets, or 0 to double the image.
	Target int `json:"target,omitempty"`
}

// Upscale runs upscale jobs on Radiance's /v1/upscales; the job's model is the restoration model.
type Upscale struct {
	db       *store.Store
	files    *media.Files
	client   *radiance.Client
	interval time.Duration
}

func NewUpscale(db *store.Store, files *media.Files, client *radiance.Client, interval time.Duration) *Upscale {
	return &Upscale{db, files, client, interval}
}

// UpscaleOptions lists the restoration models on the account's catalogue, offering each target
// whose square fits the model's output.
func (q *Queue) UpscaleOptions(ctx context.Context, a store.Account) (UpscaleOptions, error) {
	p := q.providers["upscale"].(*Upscale)
	models, err := p.client.Catalogue(ctx, p.db, a)
	if err != nil {
		return UpscaleOptions{}, fmt.Errorf("%w: %v", ErrUpscaleUnavailable, err)
	}
	engines := []UpscaleEngine{}
	for _, model := range models {
		if restoration := model.Capabilities.Restoration; restoration != nil {
			targets := []int{}
			for _, target := range upscaleTargets {
				if target*target <= restoration.MaxOutputPixels {
					targets = append(targets, target)
				}
			}
			engines = append(engines, UpscaleEngine{model.ID, targets})
		}
	}
	return UpscaleOptions{engines}, nil
}

// Authorize lets check refuse a model, since it reads the model's card anyway.
func (p *Upscale) Authorize(context.Context, store.Account, string) error { return nil }

func (p *Upscale) Admit(context.Context, *sql.Tx, store.Job) error { return nil }

func (p *Upscale) Credits(store.Job) int { return 0 }

// check reads an upscale's request and source and that its model can make it.
func (p *Upscale) check(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage) error {
	if job.ParentID == nil {
		return FieldError{"parentId", fmt.Errorf("%w: choose the image to upscale", ErrInvalidJob)}
	}
	source, err := p.db.Media(ctx, a.ID, *job.ParentID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && (source.DeletedAt != nil || source.Hidden) {
		return FieldError{"parentId", fmt.Errorf("%w: choose an image in your gallery to upscale", ErrInvalidJob)}
	}
	if err != nil {
		return err
	}
	if source.Kind != "image" {
		return FieldError{"parentId", fmt.Errorf("%w: upscaling takes images only", ErrInvalidJob)}
	}
	request, err := upscaleRequest(params)
	if err != nil {
		return err
	}
	models, err := p.client.Catalogue(ctx, p.db, a)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpscaleUnavailable, err)
	}
	i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == job.Model && m.Capabilities.Restoration != nil })
	if i < 0 {
		return FieldError{"model", fmt.Errorf("%w: choose a model that upscales", ErrInvalidJob)}
	}
	restoration := models[i].Capabilities.Restoration
	width, height := upscaleSize(source, request.Target)
	scale := upscaleScale(source, width, height)
	switch {
	case request.Target != 0 && request.Target <= max(source.Width, source.Height):
		return FieldError{"request.target", fmt.Errorf("%w: the image is already %d px on its long side", ErrInvalidJob, max(source.Width, source.Height))}
	case !slices.Contains(restoration.Scales, scale):
		return FieldError{"request.target", fmt.Errorf("%w: %s can't enlarge this image to %dx%d", ErrInvalidJob, job.Model, width, height)}
	case source.Width*source.Height*scale*scale > restoration.MaxOutputPixels:
		return FieldError{"request.target", fmt.Errorf("%w: %dx%d is more than %s makes", ErrInvalidJob, width, height, job.Model)}
	}
	return nil
}

// upscaleScale is the factor Radiance restores at before resizing to width x height: the smallest of
// 1, 2 and 4 that covers it, or 0 when none does. Its output pixel limit applies to the source at
// that factor.
func upscaleScale(source store.Media, width, height int) int {
	for _, scale := range []int{1, 2, 4} {
		if scale*source.Width >= width && scale*source.Height >= height {
			return scale
		}
	}
	return 0
}

func upscaleRequest(params map[string]json.RawMessage) (upscaleInput, error) {
	var request upscaleInput
	body, err := json.Marshal(params)
	if err != nil {
		return request, err
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil {
		return request, FieldError{"request", fmt.Errorf("%w: an upscale takes only a target", ErrInvalidJob)}
	}
	if request.Target != 0 && !slices.Contains(upscaleTargets, request.Target) {
		return request, FieldError{"request.target", fmt.Errorf("%w: choose an upscale target of 2048 or 4096, or 0 to double the image", ErrInvalidJob)}
	}
	return request, nil
}

// upscaleSize is the size an upscale makes: the target long side at the source's aspect ratio,
// rounded as Radiance allows, or twice the source without one.
func upscaleSize(source store.Media, target int) (int, int) {
	w, h := max(1, source.Width), max(1, source.Height)
	switch {
	case target == 0:
		return 2 * w, 2 * h
	case w >= h:
		return target, max(1, int(math.Round(float64(target*h)/float64(w))))
	default:
		return max(1, int(math.Round(float64(target*w)/float64(h)))), target
	}
}

func (p *Upscale) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := upscaleRequest(requestParams(job.Request))
	if err != nil {
		return err
	}
	if job.ParentID == nil {
		return errors.New("the upscale has no source image")
	}
	source, err := p.db.Media(ctx, job.AccountID, *job.ParentID)
	if err != nil {
		return fmt.Errorf("the upscale's source image is no longer in the gallery: %w", err)
	}
	id := job.RadianceID
	if id == "" {
		// A job queued before a release, or before Radiance changed its fleet, is checked again, so
		// only a model that restores images is ever asked.
		account, err := p.db.EnabledAccount(ctx, job.AccountID)
		if err != nil {
			return err
		}
		if err := p.check(ctx, account, job, requestParams(job.Request)); err != nil {
			return err
		}
		png, err := p.files.PNG(ctx, source)
		if err != nil {
			return fmt.Errorf("Studio could not read the image to upscale: %w", err)
		}
		width, height := upscaleSize(source, request.Target)
		for {
			id, err = reporter.Submit(func(ctx context.Context) (string, error) {
				upscale, err := p.client.StartUpscale(ctx, job.Model, png, fmt.Sprintf("%dx%d", width, height))
				if err == nil && upscale.ID == "" {
					err = errors.New("Radiance returned no upscale job ID")
				}
				return upscale.ID, err
			})
			if !radiance.Busy(err) {
				break
			}
			// The model runs one upscale at a time.
			delay := p.interval
			if refused := (*radiance.HTTPError)(nil); errors.As(err, &refused) {
				delay = max(delay, refused.RetryAfter)
			}
			if err := wait(ctx, delay); err != nil {
				return err
			}
		}
		if err != nil {
			return fmt.Errorf("Upscale failed: %w", err)
		}
	}
	for {
		upscale, err := p.client.Upscale(ctx, id)
		var response *radiance.HTTPError
		switch {
		case errors.As(err, &response) && response.Status == http.StatusNotFound:
			return errors.New("Radiance no longer has the upscale, which a restart or an hour's wait does")
		case err != nil && !radiance.Temporary(err):
			return fmt.Errorf("Upscale failed: %w", err)
		case err != nil:
		case upscale.Status == "completed":
			return p.save(ctx, job, id, request, source, reporter)
		case upscale.Status == "failed":
			return fmt.Errorf("Upscale failed: %s", upscale.Error)
		case upscale.Status == "cancelled":
			return errors.New("Upscale cancelled")
		case upscale.Status == "in_progress":
			if err := reporter.Progress(upscale.Progress); err != nil {
				return err
			}
		case upscale.Status != "queued" && upscale.Status != "cancelling":
			return fmt.Errorf("Radiance returned an unknown upscale status %q", upscale.Status)
		}
		if err := wait(ctx, p.interval); err != nil {
			return err
		}
	}
}

func (p *Upscale) save(ctx context.Context, job store.Job, id string, request upscaleInput, source store.Media, reporter *Reporter) error {
	body, err := p.client.UpscaleContent(ctx, id)
	if err != nil {
		return err
	}
	data, err := io.ReadAll(io.LimitReader(body, 512<<20))
	body.Close()
	if err != nil {
		return err
	}
	size, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "png" {
		return errors.New("Radiance returned no PNG upscale")
	}
	params, err := json.Marshal(map[string]any{"upscale": map[string]any{
		"engine": job.Model, "target": request.Target, "scale": math.Round(float64(size.Width)/float64(max(1, source.Width))*100) / 100,
	}})
	if err != nil {
		return err
	}
	err = reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(data)), Record: store.Media{
		AccountID: job.AccountID, Kind: "image", MIME: "image/png", Width: size.Width, Height: size.Height,
		Prompt: source.Prompt, Model: source.Model, Params: params,
	}})
	// Radiance keeps a finished upscale for an hour, among a few dozen; Studio removes it only
	// once its copy is saved.
	reporter.AfterCommit(func() { _ = p.client.DeleteUpscale(context.WithoutCancel(ctx), id) })
	return err
}

func (p *Upscale) Cancel(ctx context.Context, job store.Job) error {
	return p.client.DeleteUpscale(ctx, job.RadianceID)
}

func requestParams(raw json.RawMessage) map[string]json.RawMessage {
	params := map[string]json.RawMessage{}
	_ = json.Unmarshal(raw, &params)
	return params
}
