package queue_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestPatchKeepsToWhatTheCardBounds(t *testing.T) {
	video := queue.Capabilities{Kind: "video", Samplers: []string{"euler"}}
	for reply, want := range map[string]string{
		`{"seed":7,"sampler":"euler","prompt":"a gum tree"}`: `map[prompt:"a gum tree" sampler:"euler" seed:7] []`,
		`{"seed":2.5}`:    `map[] [seed]`,
		`{"seed":"7"}`:    `map[] [seed]`,
		`{"seed":null}`:   `map[] [seed]`,
		`{"seed":1e3}`:    `map[] [seed]`,
		`{"prompt":null}`: `map[] [prompt]`,
		`{"sampler":"ddim","n":2,"size":"512x512","num_inference_steps":20,"seconds":8}`: `map[] [n num_inference_steps sampler seconds size]`,
	} {
		var settings map[string]json.RawMessage
		if err := json.Unmarshal([]byte(reply), &settings); err != nil {
			t.Fatal(err)
		}
		valid, ignored := video.Patch(settings)
		got := map[string]string{}
		for key, value := range valid {
			got[key] = string(value)
		}
		if fmt.Sprint(got, " ", ignored) != want {
			t.Errorf("%s: got %v %v, want %s", reply, got, ignored, want)
		}
	}
}

func TestVideoStartSlotFollowsTheCard(t *testing.T) {
	for card, want := range map[string]int{
		`{"video_generation":true}`:                                                  0,
		`{"video_generation":true,"video_image_cond":true}`:                          1,
		`{"video_generation":true,"video_image_cond":false}`:                         0,
		`{"video_generation":true,"video_max_ref_images":2}`:                         1,
		`{"video_generation":true,"video_keyframes":true}`:                           1,
		`{"video_generation":true,"video_keyframes":false,"video_max_ref_images":2}`: 0,
	} {
		var model radiance.Model
		if err := json.Unmarshal([]byte(card), &model.Capabilities); err != nil {
			t.Fatal(err)
		}
		if got := queue.ModelCapabilities(model).References; got != want {
			t.Errorf("%s: %d start slots, want %d", card, got, want)
		}
	}
}
