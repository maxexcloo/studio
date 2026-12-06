package queue

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestReuseNamesItsAction(t *testing.T) {
	image := store.Media{ID: 1, Kind: "image", Model: "m", Prompt: "a gum tree", Params: json.RawMessage(`{}`)}
	for want, r := range map[string]Reuse{"recreate": {}, "edit": {Reference: true}, "animate": {Kind: "video", Reference: true}} {
		if job, err := ReuseJob(image, r); err != nil || job.Action != want {
			t.Errorf("%+v: got %q %v, want %s", r, job.Action, err, want)
		}
	}
}
