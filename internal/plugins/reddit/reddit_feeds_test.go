package reddit_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

func TestRedditFeeds(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{
			"redlib-url": "http://redlib.internal:8080"}}})
	const r = "/api/plugins/reddit"
	apitest.Request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"bad","name":"Bad","subreddits":["ok_name"],"user":"someone"}]}`, nil, 400).Body.Close()
	saved := apitest.ReadJSON[struct {
		Items []struct {
			ID, Name   string
			Subreddits []string
		}
	}](t, apitest.Request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"plants","name":"Plants","subreddits":["Eucalyptus","r/AustralianPlants","eucalyptus"]},{"id":"artist","name":"Artist","user":"fixture"}]}`, nil, 200))
	if len(saved.Items) != 2 || saved.Items[0].ID != "plants" || len(saved.Items[0].Subreddits) != 2 || saved.Items[0].Subreddits[0] != "australianplants" {
		t.Fatalf("feeds were not normalised in the order given: %+v", saved)
	}
	many := make([]string, 101)
	for i := range many {
		many[i] = fmt.Sprintf("%q", fmt.Sprintf("sub%03d", i))
	}
	apitest.Request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"big","name":"Big","subreddits":[`+strings.Join(many, ",")+`]}]}`, nil, 400).Body.Close()
	replaced := apitest.ReadJSON[struct{ Items []struct{ ID string } }](t, apitest.Request(t, f, "PUT", r+"/feeds",
		`{"feeds":[{"id":"plants","name":"Plants","subreddits":["eucalyptus","australianplants"]}]}`, nil, 200))
	if len(replaced.Items) != 1 || replaced.Items[0].ID != "plants" {
		t.Fatalf("saving feeds should replace the old set: %+v", replaced)
	}
}

func TestRedditSavedPostsAndCollections(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{
			"redlib-url": "http://redlib.internal:8080", "blocked-subreddits": []any{"Owls"}}}})
	const r = "/api/plugins/reddit"
	type saved struct {
		Items []struct {
			List, Kind, ID string
			Post           *struct {
				Title string
				Media []struct{ File, Thumbnail string }
			}
		}
	}
	list := func() saved {
		return apitest.ReadJSON[saved](t, apitest.Request(t, f, "GET", r+"/bookmarks", "", nil, 200))
	}
	const heron = `{"post":{"id":"heron1","title":"A heron","author":"robin","subreddit":"birds","created":1,"comments":2,
		"media":[{"kind":"image","path":"/img/heron.png","file":"https://elsewhere.example/x","thumbnail":""}]}}`
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/heron1", heron, nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/heron1?list=Dawn", heron, nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/heron1", strings.Replace(heron, "/img/", "/settings/", 1), nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/other", heron, nil, 400).Body.Close()
	items := list().Items
	if len(items) != 2 || items[0].Post == nil || items[0].Post.Title != "A heron" || items[0].Post.Media[0].File != r+"/file/img/heron.png" {
		t.Fatalf("saved posts = %+v", items)
	}
	apitest.Request(t, f, "PUT", r+"/collections/Dawn", `{"name":"Morning"}`, nil, 204).Body.Close()
	if named := apitest.ReadJSON[saved](t, apitest.Request(t, f, "GET", r+"/bookmarks?list=Morning", "", nil, 200)); len(named.Items) != 1 {
		t.Fatalf("renamed collection = %+v", named)
	}
	apitest.Request(t, f, "DELETE", r+"/collections/Morning", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 1 || items[0].List != "Liked" {
		t.Fatalf("after deleting the collection = %+v", items)
	}
	apitest.Request(t, f, "PUT", r+"/collections/Liked", `{"name":"Other"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "DELETE", r+"/collections/Liked", "", nil, 400).Body.Close()
	if items = list().Items; len(items) != 1 || items[0].List != "Liked" {
		t.Fatalf("Liked must survive rename/delete attempts = %+v", items)
	}
	apitest.Request(t, f, "DELETE", r+"/bookmarks/post/heron1", "", nil, 204).Body.Close()
	// A post only in a collection stays liked as it leaves it, or as the collection goes.
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/heron1?list=Dawn", heron, nil, 204).Body.Close()
	apitest.Request(t, f, "DELETE", r+"/bookmarks/post/heron1?list=Dawn", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 1 || items[0].List != "Liked" || items[0].Post == nil {
		t.Fatalf("after leaving its only collection = %+v", items)
	}
	apitest.Request(t, f, "DELETE", r+"/bookmarks/post/heron1", "", nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/heron1?list=Dusk", heron, nil, 204).Body.Close()
	apitest.Request(t, f, "DELETE", r+"/collections/Dusk", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 1 || items[0].List != "Liked" {
		t.Fatalf("after deleting its only collection = %+v", items)
	}
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/heron1?list=Dawn", heron, nil, 204).Body.Close()
	apitest.Request(t, f, "DELETE", r+"/bookmarks/post/heron1", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 0 {
		t.Fatalf("removing a post should take it out of every collection: %+v", items)
	}
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/owl1", strings.NewReplacer("heron1", "owl1", "birds", "owls").Replace(heron), nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", r+"/bookmarks/subreddit/owls", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 0 {
		t.Fatalf("a blocked subreddit's saved posts should stay unlisted: %+v", items)
	}
}

func TestRedditProfileThatListsNothingAnswersWithASearch(t *testing.T) {
	t.Parallel()
	item := func(id string) string {
		return `<item><title>A heron</title><link>https://redlib.example/r/birds/comments/` + id + `/post/</link><author>quiet</author>` +
			`<pubDate>Mon, 7 Dec 2026 01:20:15 +0000</pubDate></item>`
	}
	redlib := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		items := ""
		switch {
		case r.URL.Path == "/user/busy/submitted.rss":
			items = item("own1")
		case r.URL.Path == "/search.rss" && r.URL.Query().Get("q") == "author:quiet" && r.URL.Query().Get("after") == "":
			items = item("found1")
		case r.URL.Path == "/user/gone/submitted.rss":
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io.WriteString(w, `<rss version="2.0"><channel>`+items+`</channel></rss>`)
	}))
	defer redlib.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{"redlib-url": redlib.URL}}})
	type page struct {
		Items    []struct{ ID string }
		Next     string
		Searched bool
	}
	list := func(query string) page {
		return apitest.ReadJSON[page](t, apitest.Request(t, f, "GET", "/api/plugins/reddit/listing?path="+query, "", nil, 200))
	}
	if got := list("/user/busy/submitted"); len(got.Items) != 1 || got.Items[0].ID != "own1" || got.Searched {
		t.Errorf("a profile with posts = %+v", got)
	}
	got := list("/user/quiet/submitted")
	if len(got.Items) != 1 || got.Items[0].ID != "found1" || !got.Searched || !strings.HasPrefix(got.Next, "search:") {
		t.Fatalf("an empty profile = %+v", got)
	}
	// Its next page goes on with the search, under the profile's own path.
	if more := list("/user/quiet/submitted&after=" + got.Next); !more.Searched {
		t.Errorf("the search's next page = %+v", more)
	}
	// With nothing to find either, the profile's own answer stands.
	apitest.Request(t, f, "GET", "/api/plugins/reddit/listing?path=/user/gone/submitted", "", nil, 502).Body.Close()
}

// Only a search goes on through further slices, so asking for one of anything else is refused rather
// than answered with the front page.
func TestRedditRefusesFurtherSlicesOfAListing(t *testing.T) {
	t.Parallel()
	redlib := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `<rss version="2.0"><channel></channel></rss>`)
	}))
	defer redlib.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{"redlib-url": redlib.URL}}})
	for query, want := range map[string]int{"/r/birds&after=more:0": 400, "/search?q=heron&after=more:0": 200, "/search?q=heron&after=more:99": 400} {
		path, after, _ := strings.Cut(query, "&after=")
		apitest.Request(t, f, "GET", "/api/plugins/reddit/listing?path="+url.QueryEscape(path)+"&after="+after, "", nil, want)
	}
}
