package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestReuseNamesItsAction(t *testing.T) {
	t.Parallel()
	image := store.Media{ID: 1, Kind: "image", Model: "m", Prompt: "a gum tree"}
	for want, r := range map[string]Reuse{"recreate": {}, "edit": {Reference: true}, "animate": {Kind: "video", Reference: true}} {
		if job, err := (&Queue{}).ReuseJob(image, r); err != nil || job.Action != want {
			t.Errorf("%+v: got %q %v, want %s", r, job.Action, err, want)
		}
	}
}

func TestReuseEditsAClipAsItsReference(t *testing.T) {
	t.Parallel()
	clip := store.Media{ID: 2, Kind: "video", Model: "v", Prompt: "a gum tree in wind"}
	job, err := (&Queue{}).ReuseJob(clip, Reuse{Reference: true})
	if err != nil || job.Action != "edit" || len(job.References) != 1 || job.References[0].Role != "video" {
		t.Fatalf("a clip's edit: %+v %v", job, err)
	}
}

// An edit's strength reaches the request only beside the picture it starts from.
func TestReuseKeepsAnEditsStrengthWithItsReferences(t *testing.T) {
	t.Parallel()
	strength := 0.3
	refs := []store.Reference{{ID: 9, Role: "reference"}}
	item := store.Media{ID: 5, Kind: "image", Model: "m", Prompt: "a gum tree", Settings: store.Settings{Strength: &strength, References: refs}}
	job, err := (&Queue{}).ReuseJob(item, Reuse{Settings: store.Settings{Size: "1536x1536", References: refs}})
	if err != nil {
		t.Fatal(err)
	}
	if s := store.SettingsOf(job.Request, job.References, nil); s.Strength == nil || *s.Strength != strength || len(s.References) != 1 {
		t.Fatalf("the edit runs again with %s and %v", job.Request, job.References)
	}
}

func TestAModelTheGatewayListsRunsInTheCloud(t *testing.T) {
	t.Parallel()
	q := &Queue{}
	q.SetCloud(func(id string) string { return map[string]string{"gpt-image-1": "image"}[id] }, nil)
	for _, test := range []struct {
		kind, model string
		want        store.Provider
	}{
		{"image", "gpt-image-1", store.ProviderCloud},
		{"video", "gpt-image-1", store.ProviderRadiance},
		{"image", "qwen-image-2.1", store.ProviderRadiance},
		{"image", "grok-imagine-image-2.0", store.ProviderCloud},
	} {
		if got := q.ProviderOf(test.kind, test.model); got != test.want {
			t.Errorf("%s makes a %s on %s, want %s", test.model, test.kind, got, test.want)
		}
	}
}
