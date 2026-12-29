package requests

import (
	"fmt"
	"math"
)

// AspectRatio writes a shape as Radiance's w:h, the nearest with a height of at most 16.
func AspectRatio(ratio float64) string {
	width, height, miss := 1, 1, math.Inf(1)
	for h := 1; h <= 16; h++ {
		w := max(1, int(math.Round(ratio*float64(h))))
		if off := math.Abs(float64(w)/float64(h) - ratio); off < miss-1e-9 {
			width, height, miss = w, h, off
		}
	}
	return fmt.Sprintf("%d:%d", width, height)
}

// Shape is what a model's defaults say of it: its speed tier and frame.
type Shape struct {
	Rank          int
	Width, Height int
	// Quick is a Fast model, which Draft First drafts on. distilled is one run at the steps it was
	// trained for (queue.Capabilities.Distilled): Dream never changes its guidance.
	Quick, Distilled bool
}

// remasterScale is the least a remaster's frame grows its source's pixels on a model of the same tier.
const remasterScale = 1.25

// Remasters reports whether this model remakes a clip from a model of shape source (known when
// that model is still configured) at width×height: never a weaker tier or a smaller frame, and
// either a stronger tier or at least remasterScale times the pixels.
func (target Shape) Remasters(source Shape, known bool, width, height int) bool {
	if width <= 0 || height <= 0 || target.Width <= 0 {
		return false
	}
	scale := float64(target.Width*target.Height) / float64(width*height)
	rank := 2
	if known {
		rank = source.Rank
	}
	return target.Rank >= rank && scale >= 1 && (target.Rank > rank || scale >= remasterScale)
}
