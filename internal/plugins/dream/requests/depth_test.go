package requests

import (
	"encoding/json"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
)

func TestProjectLimits(t *testing.T) {
	t.Parallel()
	f := func(v float64) *float64 { return &v }
	yes := true
	for _, test := range []struct {
		name   string
		c      wire.Constraints
		kind   string
		params map[string]any
		key    string
		want   any
	}{
		{"steps clamp", wire.Constraints{Ranges: map[string]wire.Span{"steps": {Max: f(4)}}}, "image", map[string]any{"num_inference_steps": 30.0}, "num_inference_steps", 4.0},
		{"steps set", wire.Constraints{Ranges: map[string]wire.Span{"steps": {Min: f(8), Max: f(12)}}}, "image", map[string]any{}, "num_inference_steps", 10.0},
		{"cfg set", wire.Constraints{Ranges: map[string]wire.Span{"cfg": {Min: f(3.5)}}}, "image", map[string]any{}, "guidance_scale", 3.5},
		{"seconds clamp", wire.Constraints{Ranges: map[string]wire.Span{"seconds": {Max: f(5)}}}, "video", map[string]any{"seconds": "8"}, "seconds", "5"},
		{"seconds set", wire.Constraints{Ranges: map[string]wire.Span{"seconds": {Min: f(6)}}}, "video", map[string]any{}, "seconds", "6"},
		{"seconds skip images", wire.Constraints{Ranges: map[string]wire.Span{"seconds": {Min: f(6)}}}, "image", map[string]any{}, "seconds", nil},
		{"count stays", wire.Constraints{Ranges: map[string]wire.Span{"count": {Min: f(3)}}}, "image", map[string]any{"n": 1.0}, "n", 1.0},
		{"transparent", wire.Constraints{Transparent: &yes}, "image", map[string]any{}, "background", "transparent"},
		{"resolution", wire.Constraints{Resolutions: wire.Sizes{Image: []string{"640x480"}, Video: []string{"848x480"}}}, "image", map[string]any{"size": "1024x1024"}, "size", "640x480"},
		{"video resolution", wire.Constraints{Resolutions: wire.Sizes{Image: []string{"640x480"}, Video: []string{"848x480"}}}, "video", map[string]any{"size": "1280x720"}, "size", "848x480"},
		{"image resolutions skip videos", wire.Constraints{Resolutions: wire.Sizes{Image: []string{"640x480"}}}, "video", map[string]any{"size": "1280x720"}, "size", "1280x720"},
		{"aspect", wire.Constraints{Aspects: []string{"portrait"}}, "image", map[string]any{"size": "1024x1024"}, "size", "832x1248"},
		{"no loras", wire.Constraints{NoLoRAs: true}, "image", map[string]any{"loras": []any{map[string]any{"name": "a"}}}, "loras", nil},
		{"allowed loras", wire.Constraints{LoRAs: []string{"b"}}, "image", map[string]any{"loras": []any{map[string]any{"name": "a"}, map[string]any{"name": "b"}}}, "loras",
			[]any{map[string]any{"name": "b"}}},
	} {
		ApplyLimits(test.params, wire.Project{Constraints: test.c}, test.kind, true, 0, capability.Set{})
		got, _ := json.Marshal(test.params[test.key])
		want, _ := json.Marshal(test.want)
		if string(got) != string(want) {
			t.Errorf("%s: %s is %s, want %s", test.name, test.key, got, want)
		}
	}
	params := map[string]any{}
	ApplyLimits(params, wire.Project{Brief: wire.Brief{LoRAs: []string{"fav"}}}, "image", true, 0, capability.Set{})
	if got, _ := json.Marshal(params["loras"]); string(got) != `[{"name":"fav","weight":1}]` {
		t.Errorf("a favourite LoRA should join a request without one: %s", got)
	}
	if n := CountWithin(1, wire.Constraints{Ranges: map[string]wire.Span{"count": {Min: f(2), Max: f(3)}}}); n != 2 {
		t.Errorf("variations should keep to the count range: %d", n)
	}
}

func TestRemasterTargets(t *testing.T) {
	t.Parallel()
	quality := Shape{Rank: 3, Width: 832, Height: 480}
	fast := Shape{Rank: 1, Width: 1280, Height: 720}
	if !quality.Remasters(fast, true, 832, 480) {
		t.Error("a stronger tier at the same frame remasters")
	}
	if fast.Remasters(quality, true, 832, 480) {
		t.Error("a weaker tier never remasters, even larger")
	}
	if !fast.Remasters(Shape{Rank: 1}, true, 832, 480) || fast.Remasters(Shape{Rank: 1}, true, 1200, 700) {
		t.Error("the same tier remasters only at 1.25 times the pixels")
	}
}
