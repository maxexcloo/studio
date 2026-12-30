package queue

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
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// UpscaleEngine is a Radiance model that upscales, the long sides and factors it can reach, and
// whether it also upscales clips.
type UpscaleEngine struct {
	ID string `json:"id"`
	// Name is the card's name, else one read from the ID.
	Name    string `json:"name"`
	Scales  []int  `json:"scales"`
	Targets []int  `json:"targets"`
	Videos  bool   `json:"videos"`
	// MaxVideoSide is the longest side an upscaled clip may have and VideoMultiple what each of its
	// sides must be a multiple of; 0 sets no limit. Radiance upscales a clip by a whole scale only.
	MaxVideoSide  int `json:"maxVideoSide"`
	VideoMultiple int `json:"videoMultiple"`
	// Strength says whether it blends the source back in below a strength of 1.
	Strength bool `json:"strength"`
}

// UpscaleOptions are the models an account can upscale with; none while Radiance serves none.
type UpscaleOptions struct {
	Engines []UpscaleEngine `json:"engines"`
	// strength is the account's own, nil for full.
	strength *float64
}

// StrengthOn is the strength an upscale on e runs at: the one asked for, else the account's where e
// takes one; nil leaves it to Radiance, which runs at full strength.
func (o UpscaleOptions) StrengthOn(e UpscaleEngine, asked *float64) *float64 {
	if asked == nil && e.Strength {
		return o.strength
	}
	return asked
}

// Engine is the first engine that upscales an image, or a clip when video, by scale; 0 takes any.
func (o UpscaleOptions) Engine(video bool, scale int) (UpscaleEngine, bool) {
	i := slices.IndexFunc(o.Engines, func(e UpscaleEngine) bool {
		return (!video || e.Videos) && (scale == 0 || slices.Contains(e.Scales, scale))
	})
	if i < 0 {
		return UpscaleEngine{}, false
	}
	return o.Engines[i], true
}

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

// catalogue reads the models the account may use, logging why it can't: the refusal reaches screens.
func (p *Upscale) catalogue(ctx context.Context, a store.Account) ([]radiance.Model, error) {
	models, err := p.client.Catalogue(ctx, p.db, a)
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("list the models that upscale", "error", err)
		}
		return nil, failures.ErrUpscaleUnavailable
	}
	return models, nil
}

// UpscaleOptions lists the upscalers on the account's catalogue with the standard upscale targets.
func (q *Queue) UpscaleOptions(ctx context.Context, a store.Account) (UpscaleOptions, error) {
	p := q.providers["upscale"].(*Upscale)
	models, err := p.catalogue(ctx, a)
	if err != nil {
		return UpscaleOptions{}, err
	}
	preferences, err := p.db.Preferences(ctx, a.ID)
	if err != nil {
		return UpscaleOptions{}, err
	}
	engines := []UpscaleEngine{}
	for _, model := range models {
		if model.Capabilities.ImageUpscale {
			e := UpscaleEngine{ID: model.ID, Name: radiance.NameOfCard(ctx, p.db, model.ID, model), Scales: model.Capabilities.UpscaleScales,
				Targets: slices.Clone(jobrequest.UpscaleTargets), Videos: upscalesVideo(model), Strength: model.Capabilities.UpscaleStrength}
			if e.Videos {
				e.MaxVideoSide, e.VideoMultiple = model.Capabilities.UpscaleMaxClipSide, model.Capabilities.UpscaleClipMultiple
			}
			engines = append(engines, e)
		}
	}
	// The first engine is the default: the account's chosen one, then one made for stills before
	// one that also upscales videos, which is slower on a still.
	chosen := func(e UpscaleEngine) bool {
		return preferences.UpscaleEngine != nil && e.ID == *preferences.UpscaleEngine
	}
	slices.SortStableFunc(engines, func(a, b UpscaleEngine) int {
		switch {
		case chosen(a) != chosen(b):
			if chosen(a) {
				return -1
			}
			return 1
		case a.Videos == b.Videos:
			return 0
		case b.Videos:
			return -1
		}
		return 1
	})
	return UpscaleOptions{engines, preferences.UpscaleStrength}, nil
}

// upscaleAfter queues an upscale of each image a finished job made, the second half of a draft
// then upscale: with the model, size and strength the job chose, else
// the account's first upscaler at 2× and its strength.
func (q *Queue) upscaleAfter(job store.Job) {
	if job.Route() != "image" {
		return
	}
	ctx := context.WithoutCancel(q.ctx)
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		slog.Error("find the account to upscale for", "job", job.ID, "error", err)
		return
	}
	size, err := jobrequest.AfterSize(job.UpscaleAfter.Size)
	if err != nil {
		slog.Error("upscale after a draft", "job", job.ID, "error", err)
		return
	}
	// A target needs whichever scale reaches it, so any upscaler may do.
	scale := size.Factor()
	if size.Target != 0 {
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	engine, ok := options.Engine(false, scale)
	if i := slices.IndexFunc(options.Engines, func(e UpscaleEngine) bool { return e.ID == job.UpscaleAfter.Model }); i >= 0 {
		engine, ok = options.Engines[i], true
	}
	if err != nil || !ok {
		slog.Warn("upscale after a draft", "job", job.ID, "engines", len(options.Engines), "error", err)
		return
	}
	if engine.Strength {
		size.Strength = options.StrengthOn(engine, job.UpscaleAfter.Strength)
	}
	request, _ := json.Marshal(size)
	for _, id := range job.ResultIDs {
		_, err := q.Admit(ctx, a, store.Job{Kind: "upscale", Model: engine.ID, Request: request, ParentID: &id})
		if err != nil {
			slog.Error("upscale after a draft", "job", job.ID, "media", id, "error", err)
		}
	}
}

// UpscaleIdle queues an upscale of item to size, as jobrequest.AfterSize reads it, as Dream's work under ref. It
// reports false for an item already that large, or that no upscaler takes.
func (q *Queue) UpscaleIdle(ctx context.Context, a store.Account, item store.Media, size, ref string) (bool, error) {
	request, err := jobrequest.AfterSize(size)
	if err != nil {
		return false, err
	}
	scale := request.Factor()
	if request.Target != 0 {
		if request.Target <= max(item.Width, item.Height) {
			return false, nil
		}
		// A target needs whichever scale reaches it, so any upscaler may do.
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	if err != nil {
		return false, err
	}
	engine, ok := options.Engine(item.Kind == "video", scale)
	if !ok {
		return false, nil
	}
	request.Strength = options.StrengthOn(engine, nil)
	body, _ := json.Marshal(request)
	_, err = q.Admit(ctx, a, store.Job{Kind: "upscale", Model: engine.ID, Request: body, ParentID: &item.ID, Origin: store.UpgradeOrigin.Kind, OriginRef: ref})
	return err == nil, err
}

// Authorize lets check refuse a model, since it reads the model's card anyway.
func (p *Upscale) Authorize(context.Context, store.Account, string) error { return nil }

func (p *Upscale) Admit(context.Context, *sql.Tx, store.Job) error { return nil }

// check reads an upscale's request and source and that its model can make it.
func (p *Upscale) check(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage) error {
	if job.ParentID == nil {
		return failures.FieldError{Field: "parentId", Err: fmt.Errorf("%w: choose the image to upscale", failures.ErrInvalidJob)}
	}
	source, err := p.db.Media(ctx, a.ID, *job.ParentID)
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
	models, err := p.catalogue(ctx, a)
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
		case !upscalesVideo(models[i]):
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

// upscalesVideo says whether an upscaler also upscales clips: its card's video_upscale, else, on a
// card from before Radiance stated it, a clip limit over one frame.
func upscalesVideo(model radiance.Model) bool {
	if v := model.Capabilities.VideoUpscale; v != nil {
		return *v
	}
	return model.Capabilities.UpscaleMaxFrames > 1
}

// upscaleScale is the factor Radiance restores at before resizing to width x height: the smallest of
// 1, 2 and 4 that covers it, or 0 when none does.
func upscaleScale(source store.Media, width, height int) int {
	for _, scale := range []int{1, 2, 4} {
		if scale*source.Width >= width && scale*source.Height >= height {
			return scale
		}
	}
	return 0
}

// upscaleSize is the size an upscale makes: the target long side at the source's aspect ratio,
// or the source at its scale without one.
func upscaleSize(source store.Media, request jobrequest.Upscale) (int, int) {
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
func upscaleFactor(source store.Media, request jobrequest.Upscale) float64 {
	if request.Target == 0 {
		return float64(request.Factor())
	}
	return float64(request.Target) / float64(max(1, source.Width, source.Height))
}

func (p *Upscale) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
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
	source, err := p.db.Media(ctx, job.AccountID, *job.ParentID)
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
	account, err := p.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return err
	}
	if err := p.check(ctx, account, job, jobrequest.Params(job.Request)); err != nil {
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
	return reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(data)), Record: store.Media{
		AccountID: job.AccountID, Kind: "image", MIME: "image/png", Width: size.Width, Height: size.Height,
		Prompt: source.Prompt, Model: source.Model, Settings: source.Settings,
	}})
}

// upscaleVideo queues a clip's upscale on Radiance, or follows the one already queued, as any video
// job.
func (p *Upscale) upscaleVideo(ctx context.Context, job store.Job, source store.Media, request jobrequest.Upscale, reporter *Reporter) error {
	reason := fleet.HoldReason(p.client, p.db, job.Model)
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
	return followVideo(ctx, p.client, p.interval, id, submit, reporter, reason, func(video radiance.Video) (store.Media, error) {
		width, height := radiance.Size(video.Size)
		duration, _ := strconv.ParseFloat(video.Seconds, 64)
		return store.Media{
			AccountID: job.AccountID, Kind: "video", MIME: "video/mp4", Width: width, Height: height,
			Duration: cmp.Or(duration, source.Duration), Prompt: source.Prompt, Model: source.Model, Settings: source.Settings,
		}, nil
	})
}

// Cancel stops a clip's upscale on Radiance; an image's closes with its request.
func (p *Upscale) Cancel(ctx context.Context, job store.Job) error {
	if job.RadianceID == "" {
		return nil
	}
	return p.client.CancelVideo(ctx, job.RadianceID)
}
