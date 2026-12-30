package requests

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue/capability"
)

func TestAspectRatioReadsAShapeAsRadianceDoes(t *testing.T) {
	t.Parallel()
	for ratio, want := range map[float64]string{0.67: "2:3", 0.56: "9:16", 0.75: "3:4", 1.5: "3:2", 1.75: "7:4", 1.78: "16:9", 1: "1:1"} {
		if got := AspectRatio(ratio); got != want {
			t.Errorf("aspectRatio(%v) = %s, want %s", ratio, got, want)
		}
	}
}

func TestClipsTakeLengthsTheirCardMakes(t *testing.T) {
	t.Parallel()
	card := capability.Set{Length: &capability.VideoLength{MinFrames: 49, MaxFrames: 193, FrameStep: 8, FPS: 24}, DefaultSteps: 30, MaxSteps: 50}
	seen := map[any]bool{}
	for range 1000 {
		params := map[string]any{}
		ClipSettings(params, card, 0)
		seen[params["seconds"]] = true
	}
	if len(seen) != 2 || !seen["5"] || !seen["8"] {
		t.Fatalf("a clip should take a length its card makes: %v", seen)
	}
	params := map[string]any{"seconds": "3"}
	ClipSettings(params, card, 0)
	if params["seconds"] != "3" || params["num_inference_steps"] != nil {
		t.Fatalf("a remaster keeps its length and its model's steps: %v", params)
	}
	ClipSettings(params, card, 5)
	if params["seconds"] != "5" {
		t.Fatalf("Settings › Models' length wins: %v", params)
	}
	ClipSettings(params, card, 10)
	if params["seconds"] != "8" {
		t.Fatalf("Settings › Models' length should be cut to the longest the model makes: %v", params)
	}
	// A model whose card makes long clips in a single window draws them; rolling-window-only
	// MaxLongFrames past MaxFrames must never auto-draw looping long clips.
	long := map[string]any{}
	LongClip(long, card, "sometimes")
	if long["seconds"] != nil {
		t.Fatalf("a model that makes no long clip should draw none: %v", long)
	}
	card.Length.MaxLongFrames = 1200
	for range 200 {
		rolling := map[string]any{}
		LongClip(rolling, card, "often")
		if rolling["seconds"] != nil {
			t.Fatalf("rolling-window-only MaxLongFrames past MaxFrames should never auto-draw: %v", rolling)
		}
	}
	card.Length.MaxFrames = 600
	off := map[string]any{}
	for range 200 {
		LongClip(off, card, "off")
	}
	if off["seconds"] != nil {
		t.Fatalf("longClips off should never draw a long clip: %v", off)
	}
	drawn := 0
	longSeen := map[any]bool{}
	for range 2000 {
		params := map[string]any{}
		LongClip(params, card, "sometimes")
		if params["seconds"] != nil {
			drawn++
			longSeen[params["seconds"]] = true
			if params["seconds"] != "15" && params["seconds"] != "20" {
				t.Fatalf("a long clip should take a length its card makes: %v", params)
			}
			ClipSettings(params, card, 8)
			if params["seconds"] != "15" && params["seconds"] != "20" {
				t.Fatalf("a clip drawn long should stay long: %v", params)
			}
		}
	}
	if drawn < 300 || drawn > 520 || !longSeen["15"] || !longSeen["20"] {
		t.Fatalf("about a fifth of the clips should be long across 15s and 20s: %d of 2000, seen %v", drawn, longSeen)
	}
	card.Length.MaxFrames = 1200
	fullLongSeen := map[any]bool{}
	for range 400 {
		params := map[string]any{}
		LongClip(params, card, "often")
		if params["seconds"] != nil {
			fullLongSeen[params["seconds"]] = true
		}
	}
	for _, want := range []string{"15", "20", "30", "45"} {
		if !fullLongSeen[want] {
			t.Fatalf("expected long clip length %s to be drawn when MaxFrames allows it: %v", want, fullLongSeen)
		}
	}
	card.Length.MaxFrames, card.Length.MaxLongFrames = 200, 0
	params = map[string]any{"seconds": "20"}
	ClipSettings(params, card, 8)
	if params["seconds"] != "8" {
		t.Fatalf("a model that makes no long clip should fall back to the usual length: %v", params)
	}
	params = map[string]any{"seconds": "10"}
	ClipSettings(params, card, 0)
	if params["seconds"] != "8" {
		t.Fatalf("a clip planned for another model should take the longest this one makes: %v", params)
	}
}
