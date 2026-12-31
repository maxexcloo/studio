package storyboard

import (
	"context"
	"math"
	"time"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A video model makes only some lengths, so a shot rarely comes out at just the one asked for. What
// was asked is kept as it is, beside the length it comes out at on the model as it is now.

// lengthsWait is how long a storyboard waits for Radiance's models before it shows without them.
const lengthsWait = 3 * time.Second

// lengths are what each whole second asked of a video model comes out at, from 1 to the longest it
// makes, or none while that isn't known.
func (s *service) lengths(ctx context.Context, a accounts.Account, model string) []float64 {
	ctx, cancel := context.WithTimeout(ctx, lengthsWait)
	defer cancel()
	l := generation.Service{Services: s.Services}.ClipLength(ctx, a, model)
	if l == nil {
		return nil
	}
	var out []float64
	for n := 1; n <= settings.MaxVideoSeconds && float64(n)*l.FPS <= float64(max(l.MaxFrames, l.MaxLongFrames)); n++ {
		out = append(out, l.Made(float64(n)))
	}
	return out
}

// timedShot is a shot's length as asked, and that of its clip while one matches it, else 0.
type timedShot struct {
	Seconds int     `json:"seconds"`
	Clip    float64 `json:"clip"`
}

// length is what the shot comes out at: its clip's own length, else what its model makes of the
// length asked for, else that length itself.
func (t timedShot) length(lengths []float64) float64 {
	if t.Clip > 0 {
		return t.Clip
	}
	if t.Seconds <= len(lengths) {
		return lengths[t.Seconds-1]
	}
	return float64(t.Seconds)
}

// total is how long shots run together.
func total(shots []timedShot, lengths []float64) float64 {
	var sum float64
	for _, t := range shots {
		sum += t.length(lengths)
	}
	return hundredths(sum)
}

func hundredths(seconds float64) float64 { return math.Round(seconds*100) / 100 }

// measure gives a storyboard and its shots the lengths they come out at.
func (b *storyboard) measure(lengths []float64) {
	shots := make([]timedShot, len(b.Shots))
	for i, t := range b.Shots {
		shots[i].Seconds = t.Seconds
		if t.Clip != nil && !t.ClipStale && !t.ClipJob.open() {
			shots[i].Clip = t.Clip.Duration
		}
		b.Shots[i].Length = hundredths(shots[i].length(lengths))
	}
	b.Length = total(shots, lengths)
	for _, l := range lengths {
		b.Lengths = append(b.Lengths, hundredths(l))
	}
}
