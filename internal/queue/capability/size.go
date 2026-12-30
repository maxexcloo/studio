package capability

import (
	"cmp"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
)

// StandardPixels is the canvas Chat, MCP and Recreate make in a shape they choose, where the card
// names no default size.
const StandardPixels = 1024 * 1024

// Area is the canvas a shape Studio chooses is made at: the card's default size's, since some
// models make broken pictures well below it, else StandardPixels.
func (c Set) Area() int {
	if width, height := radiance.Size(c.DefaultSize); width > 0 && height > 0 {
		return width * height
	}
	return StandardPixels
}

// Fit is a width:height ratio at about area pixels, within the pixels the card allows and no fewer
// than it needs, each side a multiple of its size multiple, else 16. The composer sizes pictures the
// same way (fit in profile.ts): testdata/sizing_golden.json holds the two together.
func (c Set) Fit(ratio float64, area int) string {
	area = max(area, c.floor())
	if c.MaxPixels > 0 {
		area = min(area, c.MaxPixels)
	}
	multiple := c.multiple()
	w, h := math.Sqrt(float64(area)*ratio), math.Sqrt(float64(area)/ratio)
	// A side a hair under its multiple by floating point is on it.
	side := func(v float64) int {
		return max(multiple, int(math.Floor(v/float64(multiple)+1e-9))*multiple)
	}
	return c.stepUp(side(w), side(h), ratio)
}

func (c Set) multiple() int { return cmp.Or(c.SizeMultiple, 16) }

// floor is the fewest pixels the model is run at: its MinPixels, held to its most.
func (c Set) floor() int {
	if c.MaxPixels > 0 {
		return min(c.MinPixels, c.MaxPixels)
	}
	return c.MinPixels
}

// stepUp is a size whose sides were rounded down, grown a step at a time, the side short of the ratio
// first and a square's both at once, until it has the model's fewest pixels. One that would pass its most stays as it is: where
// the two are equal, only some shapes land on them exactly.
func (c Set) stepUp(width, height int, ratio float64) string {
	w, h := width, height
	for w*h < c.floor() {
		m := c.multiple()
		switch {
		case ratio == 1 && w == h && (c.MaxPixels <= 0 || (w+m)*(h+m) <= c.MaxPixels):
			w, h = w+m, h+m
		case float64(w)/float64(h) > ratio:
			h += m
		default:
			w += m
		}
		if c.MaxPixels > 0 && w*h > c.MaxPixels {
			return fmt.Sprintf("%dx%d", width, height)
		}
	}
	return fmt.Sprintf("%dx%d", w, h)
}

// lift is a size with at least the model's fewest pixels, at the same shape, and whether the one
// given was short of them by more than rounding its sides down to the model's multiple explains.
func (c Set) lift(width, height int) (size string, short bool) {
	size = fmt.Sprintf("%dx%d", width, height)
	m := c.multiple()
	w, h := width/m*m, height/m*m
	if width <= 0 || height <= 0 || w*h >= c.floor() {
		return size, false
	}
	ratio := float64(width) / float64(height)
	if (w+m)*(h+m) > c.floor() {
		return c.stepUp(max(w, m), max(h, m), ratio), false
	}
	return c.Fit(ratio, c.floor()), true
}

// Lifted is a "WxH" size with at least the model's fewest pixels; one that doesn't read stays.
func (c Set) Lifted(size string) string {
	if w, h := radiance.Size(size); w > 0 && h > 0 {
		size, _ = c.lift(w, h)
	}
	return size
}

// Fitted is a size held to what the model makes: one past its most takes the most it makes at that
// shape, and one short of its fewest those.
func (c Set) Fitted(width, height int) string {
	if c.MaxPixels > 0 && width*height > c.MaxPixels {
		return c.Fit(float64(width)/float64(height), c.MaxPixels)
	}
	size, _ := c.lift(width, height)
	return size
}

// CheckLeast refuses an image size under the fewest pixels the model draws well at, naming the
// smallest it makes in that shape.
func (c Set) CheckLeast(width, height int) error {
	if least, short := c.lift(width, height); short {
		return fmt.Errorf("%w: %dx%d is smaller than this model makes (%d pixels); choose at least %s", failures.ErrInvalidJob, width, height, c.floor(), least)
	}
	return nil
}

// Draft is the size a draft is made at in a width:height ratio, or for 0 in the offered shape
// nearest the card's default size: about StandardPixels, less where the model's own size is smaller, and never under its
// MinPixels.
func (c Set) Draft(ratio float64) string {
	width, height := radiance.Size(c.DefaultSize)
	own := width * height
	if ratio == 0 {
		if own > 0 && own <= DraftThreshold && own >= c.MinPixels {
			return c.DefaultSize
		}
		ratio = 1
		if own > 0 {
			ratio = offeredRatio(width, height)
		}
	}
	return c.Fit(ratio, min(c.Area(), StandardPixels))
}

// Ratio reads a width:height aspect such as 16:9, refusing one past 4:1 either way.
func Ratio(aspect string) (float64, bool) {
	w, h, ok := strings.Cut(aspect, ":")
	x, errX := strconv.ParseFloat(w, 64)
	y, errY := strconv.ParseFloat(h, 64)
	if !ok || errX != nil || errY != nil || x <= 0 || y <= 0 || x/y > 4 || y/x > 4 {
		return 0, false
	}
	return x / y, true
}

// DraftThreshold is the pixel ceiling for a ~1K draft image (StandardPixels with a 5% rounding margin),
// and RemakePixels (1.5K) is the native remake target for models whose default is 1K but
// whose card allows larger output.
const (
	DraftThreshold = StandardPixels * 105 / 100
	RemakePixels   = 1456 * 1456
)

// ImageAspects and VideoAspects are the shapes Studio offers, in portrait and landscape pairs: an
// image's from square outwards, a video's from widescreen in. ImageTiers are an image's resolutions by
// their pixels, each a square canvas: 0.5K, 1K, 1.5K and 2K. The composer reads all three from types.gen.ts.
var (
	ImageAspects = []string{"1:1", "4:5", "3:4", "4:3", "2:3", "3:2", "9:16", "16:9"}
	VideoAspects = []string{"16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "1:1"}
	ImageTiers   = []int{704 * 704, StandardPixels, RemakePixels, 2048 * 2048}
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
