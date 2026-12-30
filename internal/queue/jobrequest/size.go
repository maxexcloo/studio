package jobrequest

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// applyDraftSize scales a bulk image job down to ~1K, or its model's MinPixels, and marks it a draft
// when the batch meets the account's Images Bulk Draft threshold. One already about 1K is a draft as
// it is; one its model can't make smaller runs at full size and isn't, as there is nothing to upgrade.
// A draft run again stays one. Dream's own work keeps the size Dream chose.
func (f Fitter) applyDraftSize(ctx context.Context, a accounts.Account, job *store.Job, params map[string]json.RawMessage, batchImages int) error {
	if job.Route() != "image" || job.Action == "upscale" {
		return nil
	}
	again := job.Draft
	if !again {
		if job.Background() {
			return nil
		}
		prefs, err := f.db.Settings.Preferences(ctx, a.ID)
		if err != nil {
			return err
		}
		minImages := prefs.DraftThreshold()
		var count int
		_ = json.Unmarshal(params["n"], &count)
		if minImages <= 0 || max(batchImages, count) < minImages {
			return nil
		}
		job.Draft = true
	}
	if job.Provider == provenance.ProviderCloud {
		var res string
		if json.Unmarshal(params["resolution"], &res) == nil && (res == "2k" || res == "4k") {
			params["resolution"], _ = json.Marshal("1k")
		}
		var size string
		if json.Unmarshal(params["size"], &size) == nil {
			if w, h := radiance.Size(size); w > 0 && h > 0 && w*h > capability.DraftThreshold {
				draft := capability.Set{Kind: "image", SizeMultiple: 16}.Fit(float64(w)/float64(h), capability.StandardPixels)
				if dw, dh := radiance.Size(draft); dw > 0 && dh > 0 && dw*dh < w*h {
					params["size"], _ = json.Marshal(draft)
				}
			}
		}
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return err
	}
	var size string
	_ = json.Unmarshal(params["size"], &size)
	intended := cmp.Or(size, card.Capabilities.ImageDefaultSize)
	w, h := radiance.Size(intended)
	if w <= 0 || h <= 0 || w*h <= capability.DraftThreshold {
		return nil
	}
	c := capability.ModelCapabilities(card)
	draft := c.Draft(float64(w) / float64(h))
	if dw, dh := radiance.Size(draft); dw > 0 && dh > 0 && dw*dh < w*h {
		params["size"], _ = json.Marshal(draft)
		return nil
	}
	// A draft run again comes in at its draft's size, under the model's own in that shape.
	ow, oh := radiance.Size(c.Fit(float64(w)/float64(h), c.Area()))
	job.Draft = again && w*h < ow*oh
	return nil
}

// fitSize rounds an image job's "WxH" size down to its model's multiple, as Radiance does, and
// refuses one larger than the model makes, once the model's card states its limits.
func (f Fitter) fitSize(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	var size string
	if job.Route() != "image" || json.Unmarshal(params["size"], &size) != nil {
		return nil
	}
	width, height := radiance.Size(size)
	if width <= 0 || height <= 0 {
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return err
	}
	c := card.Capabilities
	if m := c.ImageSizeMultiple; m > 0 {
		width, height = width/m*m, height/m*m
		if width == 0 || height == 0 {
			return fmt.Errorf("%w: each side must be at least %d pixels", failures.ErrInvalidJob, m)
		}
		params["size"], _ = json.Marshal(strconv.Itoa(width) + "x" + strconv.Itoa(height))
	}
	if c.ImageMaxPixels > 0 && width*height > c.ImageMaxPixels {
		return fmt.Errorf("%w: %dx%d is larger than this model makes (%d pixels)", failures.ErrInvalidJob, width, height, c.ImageMaxPixels)
	}
	return nil
}

// liftSize keeps an image job from running under the fewest pixels its model draws well at. A size
// someone asked for is refused, naming the smallest that shape takes. One Studio chose, or that comes
// with a run made again or moved from another model, is lifted, as is a default too small for the model.
func (f Fitter) liftSize(ctx context.Context, job store.Job, params map[string]json.RawMessage, asked bool) error {
	if job.Route() != "image" {
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return err
	}
	c := capability.ModelCapabilities(card)
	var size string
	_ = json.Unmarshal(params["size"], &size)
	given := cmp.Or(size, card.Capabilities.ImageDefaultSize)
	width, height := radiance.Size(given)
	if width <= 0 || height <= 0 {
		return nil
	}
	carried := job.RetryOf != 0 || job.ParentID != nil || job.Draft || job.Background() || Moving(ctx)
	if asked && size != "" && !carried {
		if err := c.CheckLeast(width, height); err != nil {
			return err
		}
	}
	if lifted := c.Lifted(given); lifted != given {
		params["size"], _ = json.Marshal(lifted)
	}
	return nil
}

// Resize fits the size of an image job moving to another model to that model's card: one larger than
// it makes takes the most it makes, at the same shape, and one under its MinPixels those. A clip keeps
// its size, which Radiance fits to the model's own (radiance.StartVideo).
func Resize(card radiance.Model, params map[string]json.RawMessage) {
	var size string
	if json.Unmarshal(params["size"], &size) != nil {
		return
	}
	width, height := radiance.Size(size)
	c := capability.ModelCapabilities(card)
	if width <= 0 || height <= 0 || c.Kind != "image" {
		return
	}
	if fitted := c.Fitted(width, height); fitted != size {
		params["size"], _ = json.Marshal(fitted)
	}
}

// FrameVideo asks Radiance for a video framed like its first picture, on the model's own canvas, when
// the job names no size or target; otherwise Radiance stretches the picture to the default canvas. An
// extension keeps the resolution its clip was asked for, where the same model made it.
func (f Fitter) FrameVideo(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) {
	if job.Kind != "video" || params["size"] != nil || params["target"] != nil {
		return
	}
	if len(job.References) == 0 || job.References[0].Role != "start" {
		return
	}
	picture, err := f.db.Items.Media(ctx, account, job.References[0].ID)
	if err != nil || picture.Width <= 0 || picture.Height <= 0 {
		return
	}
	if job.Action == "extend" && job.ParentID != nil {
		if clip, err := f.db.Items.Media(ctx, account, *job.ParentID); err == nil && clip.Model == job.Model {
			if width, height := radiance.Size(clip.Settings.Size); width > 0 && height > 0 {
				scale := float64(min(width, height)) / float64(min(picture.Width, picture.Height))
				params["size"], _ = json.Marshal(fmt.Sprintf("%.0fx%.0f", float64(picture.Width)*scale, float64(picture.Height)*scale))
				return
			}
		}
	}
	params["target"], _ = json.Marshal(map[string]string{"aspect_ratio": radiance.Aspect(picture.Width, picture.Height)})
}

// FrameEdit reshapes the default size a hook gave an image edit to its last picture, as Radiance
// frames an edit that names no size.
func (f Fitter) FrameEdit(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) {
	var size string
	if job.Route() != "image" || len(job.References) == 0 || json.Unmarshal(params["size"], &size) != nil {
		return
	}
	width, height := radiance.Size(size)
	picture, err := f.db.Items.Media(ctx, account, job.References[len(job.References)-1].ID)
	if err != nil || picture.Width <= 0 || picture.Height <= 0 || width <= 0 || height <= 0 {
		return
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return
	}
	params["size"], _ = json.Marshal(capability.ModelCapabilities(card).Fit(float64(picture.Width)/float64(picture.Height), width*height))
}
