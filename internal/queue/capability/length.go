package capability

import (
	"math"

	"github.com/maxexcloo/studio/internal/radiance"
)

// VideoLength is a video model's clips: MinFrames to MaxFrames frames in one go (and up to
// MaxLongFrames in parts, each starting from the last frame of the one before) in steps of FrameStep, played at FPS. Radiance
// rounds a requested length up to the next clip it makes.
type VideoLength struct {
	MinFrames     int     `json:"minFrames"`
	MaxFrames     int     `json:"maxFrames"`
	MaxLongFrames int     `json:"maxLongFrames,omitempty"`
	FrameStep     int     `json:"frameStep"`
	FPS           float64 `json:"fps"`
}

// WithoutParts leaves out the lengths a model only reaches in parts, for an account whose prompts
// Studio can't write.
func (c Set) WithoutParts() Set {
	if c.Length != nil {
		length := *c.Length
		length.MaxLongFrames = 0
		c.Length = &length
	}
	return c
}

// madeFrames rounds a clip's frames up to the next length the model makes.
func (l VideoLength) madeFrames(frames int) int {
	frames = max(frames, l.MinFrames)
	if over := (frames - l.MinFrames) % l.FrameStep; over > 0 {
		frames += l.FrameStep - over
	}
	return frames
}

// Made is how long a clip asked for at seconds runs: its frames rounded up to the next length the
// model makes, in one go or in parts.
func (l VideoLength) Made(seconds float64) float64 {
	parts := PartLengths(&l, seconds)
	if len(parts) == 0 {
		return float64(l.madeFrames(int(math.Ceil(seconds*l.FPS-1e-9)))) / l.FPS
	}
	// Each part after the first repeats a frame, which joining them drops.
	made := -float64(len(parts)-1) / l.FPS
	for _, part := range parts {
		made += part
	}
	return made
}

func LengthOf(m radiance.Model) *VideoLength {
	c := m.Capabilities
	if c.VideoMaxFrames <= 0 || c.VideoFrameStep <= 0 || c.VideoFPSNum <= 0 || c.VideoFPSDen <= 0 {
		return nil
	}
	longFrames := 0
	if inputs := VideoInputsOf(m); c.VideoMaxLongFrames > c.VideoMaxFrames && (inputs.Keyframes || !inputs.noPicture) {
		longFrames = c.VideoMaxLongFrames
	}
	return &VideoLength{MinFrames: c.VideoMinFrames, MaxFrames: c.VideoMaxFrames, MaxLongFrames: longFrames, FrameStep: c.VideoFrameStep,
		FPS: float64(c.VideoFPSNum) / float64(c.VideoFPSDen)}
}

// PartLengths splits seconds into as few even parts as the model makes, in lengths it makes, each
// after the first repeating a frame; nil for a length it makes in one go.
func PartLengths(l *VideoLength, seconds float64) []float64 {
	if l == nil || l.MaxLongFrames == 0 {
		return nil
	}
	frames := int(math.Ceil(seconds*l.FPS - 1e-9))
	if frames <= l.MaxFrames {
		return nil
	}
	longest := l.MinFrames + (l.MaxFrames-l.MinFrames)/l.FrameStep*l.FrameStep
	left := frames - 1
	n := (left + longest - 2) / (longest - 1)
	lengths := make([]float64, n)
	for i := range lengths {
		part := l.madeFrames((left+n-i-1)/(n-i) + 1)
		lengths[i] = float64(part) / l.FPS
		left = max(left-(part-1), 1)
	}
	return lengths
}
