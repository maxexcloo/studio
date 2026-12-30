package capability

import (
	"math"
	"testing"
)

func TestALengthComesOutAtOneItsModelMakes(t *testing.T) {
	t.Parallel()
	h3 := VideoLength{MinFrames: 124, MaxFrames: 345, MaxLongFrames: 1450, FrameStep: 17, FPS: 24}
	// 15 s is parts of 192 and 175 frames, one of them repeated.
	for seconds, want := range map[float64]float64{4: 124, 5: 124, 6: 158, 15: 366} {
		if got := h3.Made(seconds) * h3.FPS; math.Abs(got-want) > 1e-6 {
			t.Errorf("%v s comes out at %v frames, want %v", seconds, got, want)
		}
	}
}

func TestPartLengths(t *testing.T) {
	t.Parallel()
	h3 := &VideoLength{MinFrames: 124, MaxFrames: 345, MaxLongFrames: 1450, FrameStep: 17, FPS: 24}
	for seconds, want := range map[float64]int{5: 0, 14: 0, 15: 2, 20: 2, 30: 3, 45: 4, 60: 5} {
		parts := PartLengths(h3, seconds)
		if len(parts) != want {
			t.Fatalf("%v s makes %d parts, want %d", seconds, len(parts), want)
		}
		total := 0
		for i, part := range parts {
			frames := int(math.Round(part * h3.FPS))
			if frames < h3.MinFrames || frames > h3.MaxFrames || (frames-h3.MinFrames)%h3.FrameStep != 0 {
				t.Errorf("%v s has a part of %d frames, which the model doesn't make", seconds, frames)
			}
			if total += frames; i > 0 {
				total--
			}
		}
		if over := total - int(seconds*h3.FPS); want > 0 && (over < 0 || over > h3.FrameStep) {
			t.Errorf("%v s is made %d frames over", seconds, over)
		}
	}
}
