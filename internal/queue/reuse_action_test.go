package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestReuseNamesItsAction(t *testing.T) {
	t.Parallel()
	image := store.Media{ID: 1, Kind: "image", Model: "m", Prompt: "a gum tree"}
	for want, r := range map[string]Reuse{"recreate": {}, "edit": {Reference: true}, "animate": {Kind: "video", Reference: true}} {
		if job, err := ReuseJob(image, r); err != nil || job.Action != want {
			t.Errorf("%+v: got %q %v, want %s", r, job.Action, err, want)
		}
	}
}

func TestReuseEditsAClipAsItsReference(t *testing.T) {
	t.Parallel()
	clip := store.Media{ID: 2, Kind: "video", Model: "v", Prompt: "a gum tree in wind"}
	job, err := ReuseJob(clip, Reuse{Reference: true})
	if err != nil || job.Action != "edit" || len(job.References) != 1 || job.References[0].Role != "video" {
		t.Fatalf("a clip's edit: %+v %v", job, err)
	}
}
