package saves

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/provenance"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
)

// fixture is a Studio account beside a fake Civitai account, with what keeps its likes.
type fixture struct {
	*civitaitest.Fixture
	s *Service
}

func newFixture(t *testing.T) *fixture {
	f := civitaitest.New(t)
	from := site.New(f.Services, f.Client, "")
	return &fixture{f, New(f.Services, from, browse.New(f.Services, from))}
}

// heard records what a service's saves tell other parts.
func (f *fixture) heard() *[]plugin.Saves {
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
	f := newFixture(t)
	if err := library.Migrate(t.Context(), f.s.Store); err != nil {
		t.Fatal(err)
	}
	heard := f.heard()
	f.Exec("INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'loras','ink','Ink','','{\"versionId\":42}',0,1)")
	change := func(in BookmarkChange) {
		t.Helper()
		if _, err := f.s.ChangeBookmarks(t.Context(), f.Account, in); err != nil {
			t.Fatal(err)
		}
	}
	heron := BookmarkEdit{Kind: "media", ID: 5, Prompt: "a heron, bird", Media: &SavedMedia{Kind: "video", URL: site.ImageHost + "a/b.mp4", Width: 300, Height: 200,
		Prompt: "a heron", Resources: []provenance.Resource{{VersionID: 42, Name: "Ink"}, {VersionID: 43, Name: "Not Installed"}}}}
	change(BookmarkChange{Items: []BookmarkEdit{heron, {Kind: "model", ID: 9}}})
	// Liked again, as into a list, it is no new like.
	change(BookmarkChange{Items: []BookmarkEdit{heron}})
	if len(*heard) != 1 || (*heard)[0].Removed || !slices.Equal((*heard)[0].Items, []plugin.Save{{Key: "5", Kind: "video"}}) {
		t.Fatalf("told of %+v", *heard)
	}
	got, err := f.s.Saved(t.Context(), f.Account, "5")
	if err != nil || got.Kind != "video" || got.Prompt != "a heron" || got.Shape != 1.5 || got.Picture.Fetch == nil || !slices.Equal(got.LoRAs, []string{"ink"}) {
		t.Fatalf("read %+v, %v", got, err)
	}
	change(BookmarkChange{Items: []BookmarkEdit{{Kind: "media", ID: 5}}, Remove: true})
	if last := (*heard)[len(*heard)-1]; len(*heard) != 2 || !last.Removed || last.Items[0].Key != "5" {
		t.Fatalf("told of %+v", *heard)
	}
}

// Another host's address is never kept to fetch, and never keeps the like from saving.
func TestALikeKeepsOnlyCivitaisOwnAddress(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.heard()
	if _, err := f.s.ChangeBookmarks(t.Context(), f.Account, BookmarkChange{Items: []BookmarkEdit{{Kind: "media", ID: 5, Media: &SavedMedia{Kind: "image", URL: "http://169.254.169.254/x"}}}}); err != nil {
		t.Fatal(err)
	}
	if got, err := f.s.bookmarked(t.Context(), f.Account, 5); err != nil || got.Kind != "image" || got.URL != "" {
		t.Fatalf("kept %+v, %v", got, err)
	}
}

// A client that sends no details, as an older page does, has Civitai asked for them.
func TestALikeWithoutDetailsAsksCivitai(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"items":[{"id":5,"url":"` + site.ImageHost + `a/b.png","type":"image","nsfwLevel":1,"meta":{"meta":{"prompt":"a heron"}}}]}`))
	}))
	t.Cleanup(upstream.Close)
	f.s.site.Client, _ = remote.New(upstream.URL, "", 0)
	heard := f.heard()
	if _, err := f.s.ChangeBookmarks(t.Context(), f.Account, BookmarkChange{Items: []BookmarkEdit{{Kind: "media", ID: 5}, {Kind: "media", ID: 6}}}); err != nil {
		t.Fatal(err)
	}
	if len(*heard) != 1 || !slices.Equal((*heard)[0].Items, []plugin.Save{{Key: "5", Kind: "image"}}) {
		t.Fatalf("told of %+v", *heard)
	}
	if got, err := f.s.bookmarked(t.Context(), f.Account, 5); err != nil || got.Prompt != "a heron" {
		t.Fatalf("kept %+v, %v", got, err)
	}
}
