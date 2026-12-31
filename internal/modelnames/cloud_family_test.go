package modelnames

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestCloudCardsGoFromTheirFamilyToTheirModel(t *testing.T) {
	t.Parallel()
	still := CloudCardOf("image", "grok-imagine-image-2.0")
	if !still.Edit || still.References != 1 || !slices.Equal(still.Resolutions, []string{"1k", "2k"}) || !slices.Contains(still.Aspects, "2:1") || still.Quota != "grok" {
		t.Errorf("the image model takes %+v", still)
	}
	// One Studio doesn't know keeps its family's shapes and takes no choice of quality or resolution.
	if later := CloudCardOf("image", "grok-imagine-image-9"); later.Edit || later.Resolutions == nil || len(later.Resolutions) != 0 || len(later.Aspects) == 0 {
		t.Errorf("a later image model takes %+v", later)
	}
	clip, lite, first := CloudCardOf("video", "grok-imagine-video-1.5"), CloudCardOf("video", "grok-imagine-video-1.5-lite"), CloudCardOf("video", "grok-imagine-video")
	if !clip.Audio || !clip.EndFrame || !clip.StartFrame || clip.Length == nil || slices.Contains(clip.EndResolutions, "1080p") || !slices.Contains(clip.Resolutions, "1080p") {
		t.Errorf("the video model takes %+v", clip)
	}
	if !lite.Audio || lite.EndFrame || lite.EndResolutions != nil || first.Audio || first.EndFrame || !slices.Equal(first.Resolutions, []string{"480p", "720p"}) {
		t.Errorf("its siblings take %+v and %+v", lite, first)
	}
	for id, edits := range map[string]bool{"openai/gpt-image-1": true, "chatgpt-image-latest": true, "dall-e-2": true, "dall-e-3": false, "flux.2-pro": false, "unheard-of": false} {
		if got := CloudCardOf("image", id); got.Edit != edits || got.Resolutions != nil {
			t.Errorf("%s takes %+v", id, got)
		}
	}
	if other := CloudCardOf("video", "sora-2"); other.References != 1 || !other.StartFrame || other.Audio || other.Aspects != nil {
		t.Errorf("any other video model takes %+v", other)
	}
}

func TestALibraryRecordGoesOverACloudCard(t *testing.T) {
	t.Parallel()
	got, err := CloudCardOf("video", "sora-2").Over(json.RawMessage(`{"audio":true,"resolutions":["720p"]}`))
	if err != nil || !got.Audio || !got.StartFrame || !slices.Equal(got.Resolutions, []string{"720p"}) {
		t.Errorf("the record left %+v, %v", got, err)
	}
	if got := CloudCardOf("video", "sora-2"); got.Audio {
		t.Error("the record changed what Studio knows")
	}
}

func TestCloudKindReadsAnID(t *testing.T) {
	t.Parallel()
	for id, want := range map[string]string{
		"grok-imagine-video": "video", "grok-imagine-image-2.0": "image", "openai/gpt-image-1": "image", "flux.2-pro": "image", "wan-2.2": "video",
		"my-video-maker": "video", "some-image": "image", "image": "", "cloud/image": "", "talker": "", "grok-4": "",
	} {
		if got := CloudKind(id); got != want {
			t.Errorf("%s makes %q, want %q", id, got, want)
		}
	}
	if HostedFamily("grok-imagine-video-1.5") != "grok-imagine" || HostedFamily("flux-local") != "" || HostedNamed("grok") != "grok-imagine" || HostedNamed("video-grok-imagine-1.5") != "grok-imagine-video-1.5" {
		t.Error("only a hosted family's names are known for the cloud's")
	}
}
