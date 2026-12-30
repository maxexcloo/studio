package civitai

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
)

// heard records what a service's saves tell other parts.
func (f *syncFixture) heard() *[]plugin.Saves {
	var all []plugin.Saves
	f.s.Enabled = func(string) bool { return false }
	f.s.Publish = func(_ int64, _ string, value any) error {
		if saves, ok := value.(plugin.Saves); ok {
			all = append(all, saves)
		}
		return nil
	}
	return &all
}

func TestLikingTellsOfNewMediaAndKeepsWhatItShowed(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	if err := library.Migrate(t.Context(), f.s.Store); err != nil {
		t.Fatal(err)
	}
	heard := f.heard()
	f.exec("INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'loras','ink','Ink','','{\"versionId\":42}',0,1)")
	change := func(in bookmarkChange) {
		t.Helper()
		if _, err := f.s.changeBookmarks(t.Context(), f.account, in); err != nil {
			t.Fatal(err)
		}
	}
	heron := bookmarkEdit{Kind: "media", ID: 5, Prompt: "a heron, bird", Media: &savedMedia{Kind: "video", URL: imageHost + "a/b.mp4", Width: 300, Height: 200,
		Prompt: "a heron", Resources: []resource{{VersionID: 42, Name: "Ink"}, {VersionID: 43, Name: "Not Installed"}}}}
	change(bookmarkChange{Items: []bookmarkEdit{heron, {Kind: "model", ID: 9}}})
	// Liked again, as into a list, it is no new like.
	change(bookmarkChange{Items: []bookmarkEdit{heron}})
	if len(*heard) != 1 || (*heard)[0].Removed || !slices.Equal((*heard)[0].Items, []plugin.Save{{Key: "5", Kind: "video"}}) {
		t.Fatalf("told of %+v", *heard)
	}
	got, err := f.s.saved(t.Context(), f.account, "5")
	if err != nil || got.Kind != "video" || got.Prompt != "a heron" || got.Shape != 1.5 || got.Picture.Fetch == nil || !slices.Equal(got.LoRAs, []string{"ink"}) {
		t.Fatalf("read %+v, %v", got, err)
	}
	change(bookmarkChange{Items: []bookmarkEdit{{Kind: "media", ID: 5}}, Remove: true})
	if last := (*heard)[len(*heard)-1]; len(*heard) != 2 || !last.Removed || last.Items[0].Key != "5" {
		t.Fatalf("told of %+v", *heard)
	}
}

// Another host's address is never kept to fetch, and never keeps the like from saving.
func TestALikeKeepsOnlyCivitaisOwnAddress(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.heard()
	if _, err := f.s.changeBookmarks(t.Context(), f.account, bookmarkChange{Items: []bookmarkEdit{{Kind: "media", ID: 5, Media: &savedMedia{Kind: "image", URL: "http://169.254.169.254/x"}}}}); err != nil {
		t.Fatal(err)
	}
	if got, err := f.s.bookmarked(t.Context(), f.account, 5); err != nil || got.Kind != "image" || got.URL != "" {
		t.Fatalf("kept %+v, %v", got, err)
	}
}

// A client that sends no details, as an older page does, has Civitai asked for them.
func TestALikeWithoutDetailsAsksCivitai(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"items":[{"id":5,"url":"` + imageHost + `a/b.png","type":"image","nsfwLevel":1,"meta":{"meta":{"prompt":"a heron"}}}]}`))
	}))
	t.Cleanup(upstream.Close)
	f.s.client, _ = remote.New(upstream.URL, "", 0)
	f.s.cache = &answers{entries: map[string]answer{}}
	heard := f.heard()
	if _, err := f.s.changeBookmarks(t.Context(), f.account, bookmarkChange{Items: []bookmarkEdit{{Kind: "media", ID: 5}, {Kind: "media", ID: 6}}}); err != nil {
		t.Fatal(err)
	}
	if len(*heard) != 1 || !slices.Equal((*heard)[0].Items, []plugin.Save{{Key: "5", Kind: "image"}}) {
		t.Fatalf("told of %+v", *heard)
	}
	if got, err := f.s.bookmarked(t.Context(), f.account, 5); err != nil || got.Prompt != "a heron" {
		t.Fatalf("kept %+v, %v", got, err)
	}
}
