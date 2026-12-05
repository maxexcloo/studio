package queue

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/png"
	"io"
	"math"
	mrand "math/rand/v2"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var ErrUpscaleUnavailable = errors.New("upscaling is unavailable")

var errNoUpscaler = fmt.Errorf("%w: Studio has no upscale sidecar configured", ErrUpscaleUnavailable)

// UpscaleEngine is an engine the upscale sidecar runs, and whether it is installed.
type UpscaleEngine struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Ready bool   `json:"ready"`
	// Qualities are the presets SeedVR2 takes; the other engines take none.
	Qualities []string `json:"qualities,omitempty"`
}

// UpscaleOptions are the engines the upscale sidecar offers and the long sides an upscale may ask
// for instead of its quality's own scale.
type UpscaleOptions struct {
	Engines []UpscaleEngine `json:"engines"`
	Targets []int           `json:"targets"`
}

var upscaleTargets = []int{2048, 4096}

var upscaleEngines = []UpscaleEngine{
	{ID: "kandinsky-image", Label: "Kandinsky ImageSR 2.0"},
	{ID: "seedvr2", Label: "SeedVR2", Qualities: []string{"fast", "balanced", "high"}},
}

type upscalePreset struct {
	preScale, targetScale            float64
	maxShort, blocksToSwap, tileSize int
	// weights are the SeedVR2 DiT files the quality runs, best first.
	weights []string
}

var upscalePresets = map[string]upscalePreset{
	"fast": {1, 1.5, 1280, 16, 768, []string{"seedvr2_ema_3b_fp8_e4m3fn.safetensors"}},
	// The mixed build keeps the last block in fp16, which fixes artefacts of the plain fp8 one.
	"balanced": {0.7, 2, 2048, 32, 512, []string{
		"seedvr2_ema_7b_fp8_e4m3fn_mixed_block35_fp16.safetensors", "seedvr2_ema_7b_fp8_e4m3fn.safetensors"}},
	"high": {0.7, 3, 2816, 36, 512, []string{"seedvr2_ema_7b_fp16.safetensors"}},
}

var seedVR2Weight = regexp.MustCompile(`(?i)^seedvr2_ema_[37]b[-\w]+\.(safetensors|gguf)$`)

// upscaleInput is an upscale job's request; the job's parentId is the image it upscales.
type upscaleInput struct {
	// Quality is fast, balanced (the default) or high, for SeedVR2.
	Quality string `json:"quality,omitempty"`
	// Target is the long side to reach, one of UpscaleOptions' targets, or 0 for the quality's own scale.
	Target int `json:"target,omitempty"`
}

// Upscale runs upscale jobs on the upscale sidecar beside Radiance; the job's model is the engine.
type Upscale struct {
	db       *store.Store
	files    *media.Files
	sidecar  *radiance.Upscaler
	interval time.Duration
}

func NewUpscale(db *store.Store, files *media.Files, sidecar *radiance.Upscaler, interval time.Duration) *Upscale {
	return &Upscale{db, files, sidecar, interval}
}

// UpscaleOptions lists what the sidecar offers, or ErrUpscaleUnavailable when Studio has no
// sidecar or cannot reach it.
func (q *Queue) UpscaleOptions(ctx context.Context) (UpscaleOptions, error) {
	p, ok := q.providers["upscale"].(*Upscale)
	if !ok {
		return UpscaleOptions{}, errNoUpscaler
	}
	engines := []UpscaleEngine{}
	var unreachable error
	for _, engine := range upscaleEngines {
		inventory, err := p.inventory(ctx, engine.ID)
		var status *radiance.HTTPError
		switch {
		case errors.As(err, &status) && status.Status == http.StatusNotFound:
			continue
		case err != nil:
			unreachable = err
			continue
		}
		engine.Ready = inventory.Ready || len(inventory.Weights) > 0
		engines = append(engines, engine)
	}
	if len(engines) == 0 && unreachable != nil {
		return UpscaleOptions{}, fmt.Errorf("%w: %v", ErrUpscaleUnavailable, unreachable)
	}
	return UpscaleOptions{engines, upscaleTargets}, nil
}

func (p *Upscale) inventory(ctx context.Context, engine string) (radiance.UpscaleInventory, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	inventory, err := p.sidecar.Inventory(ctx, engine)
	if err == nil && inventory.Engine != engine {
		err = fmt.Errorf("the upscale sidecar answered for %q instead of %q", inventory.Engine, engine)
	}
	return inventory, err
}

func (p *Upscale) Authorize(_ context.Context, _ store.Account, engine string) error {
	if !slices.ContainsFunc(upscaleEngines, func(e UpscaleEngine) bool { return e.ID == engine }) {
		return fmt.Errorf("%w: choose the seedvr2 or kandinsky-image upscaler", ErrInvalidJob)
	}
	return nil
}

func (p *Upscale) Admit(context.Context, *sql.Tx, store.Job) error { return nil }

func (p *Upscale) Credits(store.Job) int { return 0 }

// check reads an upscale's request and source, filling in its quality, and that the sidecar can
// run it now.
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
	if _, err := p.plan(ctx, job.Model, request, source); err != nil {
		return err
	}
	params["quality"], err = json.Marshal(request.Quality)
	return err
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
		return request, FieldError{"request", fmt.Errorf("%w: an upscale takes only a quality and a target", ErrInvalidJob)}
	}
	if request.Quality == "" {
		request.Quality = "balanced"
	}
	if upscalePresets[request.Quality].maxShort == 0 {
		return request, FieldError{"request.quality", fmt.Errorf("%w: choose a fast, balanced or high upscale", ErrInvalidJob)}
	}
	if request.Target != 0 && !slices.Contains(upscaleTargets, request.Target) {
		return request, FieldError{"request.target", fmt.Errorf("%w: choose an upscale target of 2048 or 4096, or 0 for the quality's own size", ErrInvalidJob)}
	}
	return request, nil
}

type upscalePlan struct {
	settings url.Values
	scale    float64
}

// plan sizes an upscale from its source as Studio always has: the short side sets the size,
// capped per quality, unless a target long side is asked for; a pre-scale keeps the model's input
// within its memory budget but never below 256 pixels.
func (p *Upscale) plan(ctx context.Context, engine string, request upscaleInput, source store.Media) (upscalePlan, error) {
	inventory, err := p.inventory(ctx, engine)
	if err != nil {
		return upscalePlan{}, fmt.Errorf("%w: %v", ErrUpscaleUnavailable, err)
	}
	preset := upscalePresets[request.Quality]
	weight := ""
	if engine == "seedvr2" {
		for _, name := range preset.weights {
			if i := slices.IndexFunc(inventory.Weights, func(w string) bool { return path.Base(w) == name }); i >= 0 {
				weight = inventory.Weights[i]
				break
			}
		}
		if weight == "" {
			if i := slices.IndexFunc(inventory.Weights, seedVR2Weight.MatchString); i >= 0 {
				weight = inventory.Weights[i]
			}
		}
		if weight == "" {
			return upscalePlan{}, fmt.Errorf("%w: SeedVR2's models aren't installed", ErrUpscaleUnavailable)
		}
	} else if !inventory.Ready {
		return upscalePlan{}, fmt.Errorf("%w: %s isn't installed", ErrUpscaleUnavailable, engine)
	}
	short := float64(max(1, min(source.Width, source.Height)))
	long := float64(max(1, source.Width, source.Height))
	round := func(v float64) int { return max(16, int(math.Round(v/16))*16) }
	goal := min(round(short*preset.targetScale), preset.maxShort)
	if request.Target != 0 {
		goal = round(short * float64(request.Target) / long)
	}
	resolution := max(goal, round(short))
	aspect := long / short
	preScale := min(1, max(preset.preScale, 256/short))
	blocks := preset.blocksToSwap
	if strings.Contains(strings.ToLower(weight), "_3b") {
		blocks = min(blocks, 32)
	}
	return upscalePlan{settings: url.Values{
		"extension":     {".png"},
		"model":         {weight},
		"preScale":      {strconv.FormatFloat(math.Round(preScale*1000)/1000, 'f', -1, 64)},
		"resolution":    {strconv.Itoa(resolution)},
		"maxResolution": {strconv.Itoa(int(math.Ceil(float64(resolution) * aspect)))},
		"target":        {strconv.Itoa(request.Target)},
		"blocksToSwap":  {strconv.Itoa(blocks)},
		"tileSize":      {strconv.Itoa(preset.tileSize)},
		"seed":          {strconv.Itoa(1 + mrand.IntN(1<<31-1))},
	}, scale: math.Round(float64(resolution)/short*100) / 100}, nil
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
	plan, err := p.plan(ctx, job.Model, request, source)
	if err != nil {
		return err
	}
	id := job.RadianceID
	if id == "" {
		png, err := p.files.PNG(ctx, source)
		if err != nil {
			return fmt.Errorf("Studio could not read the image to upscale: %w", err)
		}
		for {
			id, err = reporter.Submit(func(ctx context.Context) (string, error) {
				id, err := jobID()
				if err == nil {
					ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
					defer cancel()
					err = p.sidecar.Start(ctx, job.Model, id, plan.settings, png)
				}
				return id, err
			})
			var status *radiance.HTTPError
			if !errors.As(err, &status) || status.Status != http.StatusConflict {
				break
			}
			// The sidecar runs one upscale at a time.
			if err := wait(ctx, p.interval); err != nil {
				return err
			}
		}
		if err != nil {
			return err
		}
	}
	for {
		status, err := p.sidecar.Status(ctx, job.Model, id)
		var response *radiance.HTTPError
		switch {
		case errors.As(err, &response) && response.Status == http.StatusNotFound:
			return errors.New("the upscale sidecar lost the upscale, which a restart does")
		case err != nil && !radiance.Temporary(err):
			return err
		case err != nil:
		case status.Status == "done":
			return p.save(ctx, job, id, request, plan, source, reporter)
		case status.Status == "failed" && status.Error != "":
			return fmt.Errorf("Upscale failed: %s", status.Error)
		case status.Status == "failed", status.Status == "cancelled":
			return fmt.Errorf("Upscale %s", status.Status)
		case status.Status != "running":
			return fmt.Errorf("the upscale sidecar returned an unknown status %q", status.Status)
		}
		if err := wait(ctx, p.interval); err != nil {
			return err
		}
	}
}

func (p *Upscale) save(ctx context.Context, job store.Job, id string, request upscaleInput, plan upscalePlan, source store.Media, reporter *Reporter) error {
	body, err := p.sidecar.Result(ctx, job.Model, id)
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
		return errors.New("the upscale sidecar returned no PNG image")
	}
	params, err := json.Marshal(map[string]any{"upscale": map[string]any{
		"engine": job.Model, "quality": request.Quality, "target": request.Target, "scale": plan.scale,
	}})
	if err != nil {
		return err
	}
	err = reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(data)), Record: store.Media{
		AccountID: job.AccountID, Kind: "image", MIME: "image/png", Width: size.Width, Height: size.Height,
		Prompt: source.Prompt, Model: source.Model, Params: params,
	}})
	if err == nil {
		// The sidecar keeps a finished result until told to discard it.
		_ = p.sidecar.Stop(context.WithoutCancel(ctx), job.Model, id, true)
	}
	return err
}

func (p *Upscale) Cancel(ctx context.Context, job store.Job) error {
	return p.sidecar.Stop(ctx, job.Model, job.RadianceID, false)
}

func requestParams(raw json.RawMessage) map[string]json.RawMessage {
	params := map[string]json.RawMessage{}
	_ = json.Unmarshal(raw, &params)
	return params
}

// jobID is a random UUID, the form the sidecar takes job IDs in.
func jobID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	h := hex.EncodeToString(b[:])
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:], nil
}
