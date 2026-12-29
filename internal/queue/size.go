package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strconv"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// ImageAspects and VideoAspects are the shapes Studio offers, in portrait and landscape pairs: an
// image's from square outwards, a video's from widescreen in. ImageTiers are an image's resolutions by
// their pixels, each a square canvas: 0.5K, 1K, 1.5K and 2K. The composer reads all three from types.gen.ts.
var (
	ImageAspects = []string{"1:1", "4:5", "3:4", "4:3", "2:3", "3:2", "9:16", "16:9"}
	VideoAspects = []string{"16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "1:1"}
	ImageTiers   = []int{704 * 704, StandardPixels, remakeFallbackPixels, 2048 * 2048}
)

// offeredRatio is the ratio of the offered image shape nearest a width and height.
func offeredRatio(width, height int) float64 {
	best, off := 1.0, math.Inf(1)
	for _, aspect := range ImageAspects {
		ratio, _ := Ratio(aspect)
		if d := math.Abs(math.Log(ratio * float64(height) / float64(width))); d < off {
			best, off = ratio, d
		}
	}
	return best
}

// fitSize rounds an image job's "WxH" size down to its model's multiple, as Radiance does, and
// refuses one larger than the model makes, once the model's card states its limits.
func (q *Queue) fitSize(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	var size string
	if job.Route() != "image" || json.Unmarshal(params["size"], &size) != nil {
		return nil
	}
	width, height := radiance.Size(size)
	if width <= 0 || height <= 0 {
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return err
	}
	c := card.Capabilities
	if m := c.ImageSizeMultiple; m > 0 {
		width, height = width/m*m, height/m*m
		if width == 0 || height == 0 {
			return fmt.Errorf("%w: each side must be at least %d pixels", ErrInvalidJob, m)
		}
		params["size"], _ = json.Marshal(strconv.Itoa(width) + "x" + strconv.Itoa(height))
	}
	if c.ImageMaxPixels > 0 && width*height > c.ImageMaxPixels {
		return fmt.Errorf("%w: %dx%d is larger than this model makes (%d pixels)", ErrInvalidJob, width, height, c.ImageMaxPixels)
	}
	return nil
}

// liftSize keeps an image job from running under the fewest pixels its model draws well at. A size
// someone asked for is refused, naming the smallest that shape takes. One Studio chose, or that comes
// with a run made again or moved from another model, is lifted, as is a default too small for the model.
func (q *Queue) liftSize(ctx context.Context, job store.Job, params map[string]json.RawMessage, asked bool) error {
	if job.Route() != "image" {
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return err
	}
	c := ModelCapabilities(card)
	var size string
	_ = json.Unmarshal(params["size"], &size)
	given := cmp.Or(size, card.Capabilities.ImageDefaultSize)
	width, height := radiance.Size(given)
	if width <= 0 || height <= 0 {
		return nil
	}
	carried := job.RetryOf != 0 || job.ParentID != nil || job.Draft || job.Background() || ctx.Value(movingKey{}) != nil
	if asked && size != "" && !carried {
		if err := c.CheckLeast(width, height); err != nil {
			return err
		}
	}
	if lifted := c.lifted(given); lifted != given {
		params["size"], _ = json.Marshal(lifted)
	}
	return nil
}

// resize fits the size of an image job moving to another model to that model's card: one larger than
// it makes takes the most it makes, at the same shape, and one under its MinPixels those. A clip keeps
// its size, which Radiance fits to the model's own (radiance.StartVideo).
func resize(card radiance.Model, params map[string]json.RawMessage) {
	var size string
	if json.Unmarshal(params["size"], &size) != nil {
		return
	}
	width, height := radiance.Size(size)
	c := ModelCapabilities(card)
	if width <= 0 || height <= 0 || c.Kind != "image" {
		return
	}
	if fitted := c.fitted(width, height); fitted != size {
		params["size"], _ = json.Marshal(fitted)
	}
}

// fitBackground drops a transparent background from an image job whose model's card doesn't say
// it makes one, since Radiance refuses it on an opaque model.
func (q *Queue) fitBackground(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	var background string
	if job.Route() != "image" || json.Unmarshal(params["background"], &background) != nil || background != "transparent" {
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err == nil && !card.Capabilities.ImageTransparent {
		delete(params, "background")
	}
	return err
}

// dropLoRAs leaves out the LoRAs of a job whose model's card says it applies none, which Radiance
// would refuse; the composer shows them as unavailable on it.
func (q *Queue) dropLoRAs(ctx context.Context, job *store.Job, params map[string]json.RawMessage) error {
	if params["lora"] == nil && params["loras"] == nil {
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err == nil && card.NoLoRAs() {
		delete(params, "lora")
		delete(params, "loras")
		job.LoRATriggers = nil
	}
	return err
}

// checkSeconds refuses a video job longer than its model makes, once the model's card states its
// lengths, counting frames as Radiance does. A shorter one gets the model's shortest clip. One longer
// than it makes in one go needs a text model to write its parts, unless it plays to a song.
func (q *Queue) checkSeconds(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	seconds, err := requestSeconds(params["seconds"])
	if job.Route() != "video" || err != nil {
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return err
	}
	length := videoLength(card)
	if length != nil {
		limit := length.MaxFrames
		if job.InParts || hasSong(job) {
			limit = max(limit, length.MaxLongFrames)
		}
		if math.Ceil(seconds*length.FPS-1e-9) > float64(limit) {
			return fmt.Errorf("%w: this model makes clips up to %.2f seconds", ErrInvalidJob, float64(limit)/length.FPS)
		}
	}
	return nil
}

// requestSeconds reads a video request's seconds, which may be written as a string.
func requestSeconds(raw json.RawMessage) (float64, error) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		raw = json.RawMessage(text)
	}
	return strconv.ParseFloat(string(raw), 64)
}

// frameVideo asks Radiance for a video framed like its first picture, on the model's own canvas, when
// the job names no size or target; otherwise Radiance stretches the picture to the default canvas. An
// extension keeps the resolution its clip was asked for, where the same model made it.
func (q *Queue) frameVideo(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) {
	if job.Kind != "video" || params["size"] != nil || params["target"] != nil {
		return
	}
	if len(job.References) == 0 || job.References[0].Role != "start" {
		return
	}
	picture, err := q.db.Media(ctx, account, job.References[0].ID)
	if err != nil || picture.Width <= 0 || picture.Height <= 0 {
		return
	}
	if job.Action == "extend" && job.ParentID != nil {
		if clip, err := q.db.Media(ctx, account, *job.ParentID); err == nil && clip.Model == job.Model {
			if width, height := radiance.Size(clip.Settings.Size); width > 0 && height > 0 {
				scale := float64(min(width, height)) / float64(min(picture.Width, picture.Height))
				params["size"], _ = json.Marshal(fmt.Sprintf("%.0fx%.0f", float64(picture.Width)*scale, float64(picture.Height)*scale))
				return
			}
		}
	}
	params["target"], _ = json.Marshal(map[string]string{"aspect_ratio": radiance.Aspect(picture.Width, picture.Height)})
}

// frameEdit reshapes the default size a hook gave an image edit to its last picture, as Radiance
// frames an edit that names no size.
func (q *Queue) frameEdit(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) {
	var size string
	if job.Route() != "image" || len(job.References) == 0 || json.Unmarshal(params["size"], &size) != nil {
		return
	}
	width, height := radiance.Size(size)
	picture, err := q.db.Media(ctx, account, job.References[len(job.References)-1].ID)
	if err != nil || picture.Width <= 0 || picture.Height <= 0 || width <= 0 || height <= 0 {
		return
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return
	}
	params["size"], _ = json.Marshal(ModelCapabilities(card).Fit(float64(picture.Width)/float64(picture.Height), width*height))
}
