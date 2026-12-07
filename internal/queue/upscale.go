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
	"slices"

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

// Upscale runs upscale jobs on Radiance's /v1/images/edits; the job's model is the upscaler.
type Upscale struct {
	db     *store.Store
	files  *media.Files
	client *radiance.Client
}

func NewUpscale(db *store.Store, files *media.Files, client *radiance.Client) *Upscale {
	return &Upscale{db, files, client}
}

// UpscaleOptions lists the upscalers on the account's catalogue, offering each target whose
// square fits the model's output.
func (q *Queue) UpscaleOptions(ctx context.Context, a store.Account) (UpscaleOptions, error) {
	p := q.providers["upscale"].(*Upscale)
	models, err := p.client.Catalogue(ctx, p.db, a)
	if err != nil {
		return UpscaleOptions{}, fmt.Errorf("%w: %v", ErrUpscaleUnavailable, err)
	}
	engines := []UpscaleEngine{}
	for _, model := range models {
		if model.Capabilities.ImageUpscale {
			targets := []int{}
			for _, target := range upscaleTargets {
				if fits(model, target*target) {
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
	i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == job.Model && m.Capabilities.ImageUpscale })
	if i < 0 {
		return FieldError{"model", fmt.Errorf("%w: choose a model that upscales", ErrInvalidJob)}
	}
	width, height := upscaleSize(source, request.Target)
	scale := upscaleScale(source, width, height)
	switch {
	case request.Target != 0 && request.Target <= max(source.Width, source.Height):
		return FieldError{"request.target", fmt.Errorf("%w: the image is already %d px on its long side", ErrInvalidJob, max(source.Width, source.Height))}
	case !slices.Contains(models[i].Capabilities.UpscaleScales, scale):
		return FieldError{"request.target", fmt.Errorf("%w: %s can't enlarge this image to %dx%d", ErrInvalidJob, job.Model, width, height)}
	case !fits(models[i], source.Width*source.Height*scale*scale):
		return FieldError{"request.target", fmt.Errorf("%w: %dx%d is more than %s makes", ErrInvalidJob, width, height, job.Model)}
	}
	return nil
}

// fits says whether an upscaler restores to pixels; a card without a limit states none.
func fits(model radiance.Model, pixels int) bool {
	return model.Capabilities.ImageMaxPixels == 0 || pixels <= model.Capabilities.ImageMaxPixels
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
// or twice the source without one.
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

// upscaleFactor is how many times the source Radiance resizes to: the target over the long side,
// or 2 without a target.
func upscaleFactor(source store.Media, target int) float64 {
	if target == 0 {
		return 2
	}
	return float64(target) / float64(max(1, source.Width, source.Height))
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
	// A job queued before a release, or before Radiance changed its fleet, is checked again, so
	// only a model that upscales is ever asked.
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
	// Radiance answers only once the image is done, so the job reports no progress until then,
	// and cancelling it closes the request.
	reporter.Submitted()
	data, err := p.client.UpscaleImage(ctx, job.Model, png, upscaleScale(source, width, height), upscaleFactor(source, request.Target))
	if err != nil {
		return fmt.Errorf("Upscale failed: %w", err)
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
	return reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(data)), Record: store.Media{
		AccountID: job.AccountID, Kind: "image", MIME: "image/png", Width: size.Width, Height: size.Height,
		Prompt: source.Prompt, Model: source.Model, Params: params,
	}})
}

func (*Upscale) Cancel(context.Context, store.Job) error { return nil }

func requestParams(raw json.RawMessage) map[string]json.RawMessage {
	params := map[string]json.RawMessage{}
	_ = json.Unmarshal(raw, &params)
	return params
}
