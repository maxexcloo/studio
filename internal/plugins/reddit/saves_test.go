package reddit

import (
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

func TestLikingAPostTellsOfItOnce(t *testing.T) {
	t.Parallel()
	s, a := testRedditService(t, "owls")
	var heard []plugin.Saves
	s.Publish = func(_ int64, _ string, value any) error {
		if saves, ok := value.(plugin.Saves); ok {
			heard = append(heard, saves)
		}
		return nil
	}
	shown := func(id, subreddit string, media ...postMedia) *post {
		return &post{ID: id, Title: "A heron", Subreddit: subreddit, Media: media}
	}
	like := func(id, list string, p *post) {
		t.Helper()
		if _, err := s.save(t.Context(), a, saveForm{place: place{"post", id, list}, Post: p}); err != nil {
			t.Fatal(err)
		}
	}
	unlike := func(id, list string) {
		t.Helper()
		if _, err := s.unsave(t.Context(), a, place{"post", id, list}); err != nil {
			t.Fatal(err)
		}
	}
	gallery := []postMedia{{Kind: "video", Path: "/vid/heron/720.mp4", Thumbnail: thumbURL("/img/still.png"), Width: 200, Height: 100, Caption: "at dawn"}, {Kind: "image", Path: "/img/heron.png"}}
	like("heron1", "", shown("heron1", "birds", gallery...))
	like("heron1", "Dawn", shown("heron1", "birds", gallery...))
	like("text1", "", shown("text1", "birds"))
	like("owl1", "", shown("owl1", "owls", gallery[1]))
	if len(heard) != 1 || heard[0].Site != "reddit" || heard[0].Items[0] != (plugin.Save{Key: "heron1", Kind: "video"}) {
		t.Fatalf("told of %+v", heard)
	}
	got, err := s.saved(t.Context(), a, "heron1")
	if err != nil || got.Kind != "video" || got.Title != "A heron" || got.Caption != "at dawn" || got.Prompt != "" || got.Shape != 2 || got.Picture.Key != "/img/still.png" {
		t.Fatalf("read %+v, %v", got, err)
	}
	// Out of one collection a post is still liked.
	unlike("heron1", "Dawn")
	if len(heard) != 1 {
		t.Fatalf("told of %+v", heard)
	}
	unlike("heron1", "")
	if len(heard) != 2 || !heard[1].Removed || heard[1].Items[0].Key != "heron1" {
		t.Fatalf("told of %+v", heard)
	}
}
