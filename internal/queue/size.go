package queue

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// fitSize rounds an image job's "WxH" size down to its model's multiple, as Radiance does, and
// refuses one larger than the model makes, once the model's card states its limits.
func (q *Queue) fitSize(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	var size string
	if job.Kind != "image" || json.Unmarshal(params["size"], &size) != nil {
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
