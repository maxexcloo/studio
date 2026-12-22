package httpapi_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

func TestRedditFeeds(t *testing.T) {
	t.Parallel()
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{
			"redlib-url": "http://redlib.internal:8080"}}})
	const r = "/api/plugins/reddit"
	request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"bad","name":"Bad","subreddits":["ok_name"],"user":"someone"}]}`, nil, 400).Body.Close()
	saved := readJSON[struct {
		Items []struct {
			ID, Name   string
			Subreddits []string
		}
	}](t, request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"plants","name":"Plants","subreddits":["Eucalyptus","r/AustralianPlants","eucalyptus"]},{"id":"artist","name":"Artist","user":"fixture"}]}`, nil, 200))
	if len(saved.Items) != 2 || saved.Items[0].ID != "plants" || len(saved.Items[0].Subreddits) != 2 || saved.Items[0].Subreddits[0] != "australianplants" {
		t.Fatalf("feeds were not normalised in the order given: %+v", saved)
	}
	many := make([]string, 101)
	for i := range many {
		many[i] = fmt.Sprintf("%q", fmt.Sprintf("sub%03d", i))
	}
	request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"big","name":"Big","subreddits":[`+strings.Join(many, ",")+`]}]}`, nil, 400).Body.Close()
	replaced := readJSON[struct{ Items []struct{ ID string } }](t, request(t, f, "PUT", r+"/feeds",
		`{"feeds":[{"id":"plants","name":"Plants","subreddits":["eucalyptus","australianplants"]}]}`, nil, 200))
	if len(replaced.Items) != 1 || replaced.Items[0].ID != "plants" {
		t.Fatalf("saving feeds should replace the old set: %+v", replaced)
	}
	request(t, f, "DELETE", r+"/feeds/plants", "", nil, 204).Body.Close()
}

func TestRedditSavedPostsAndCollections(t *testing.T) {
	t.Parallel()
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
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
	list := func() saved { return readJSON[saved](t, request(t, f, "GET", r+"/bookmarks", "", nil, 200)) }
	const heron = `{"post":{"id":"heron1","title":"A heron","author":"robin","subreddit":"birds","created":1,"comments":2,
		"media":[{"kind":"image","path":"/img/heron.png","file":"https://elsewhere.example/x","thumbnail":""}]}}`
	request(t, f, "PUT", r+"/bookmarks/post/heron1", heron, nil, 204).Body.Close()
	request(t, f, "PUT", r+"/bookmarks/post/heron1?list=Dawn", heron, nil, 204).Body.Close()
	request(t, f, "PUT", r+"/bookmarks/post/heron1", strings.Replace(heron, "/img/", "/settings/", 1), nil, 400).Body.Close()
	request(t, f, "PUT", r+"/bookmarks/post/other", heron, nil, 400).Body.Close()
	items := list().Items
	if len(items) != 2 || items[0].Post == nil || items[0].Post.Title != "A heron" || items[0].Post.Media[0].File != r+"/file/img/heron.png" {
		t.Fatalf("saved posts = %+v", items)
	}
	request(t, f, "PUT", r+"/collections/Dawn", `{"name":"Morning"}`, nil, 204).Body.Close()
	if named := readJSON[saved](t, request(t, f, "GET", r+"/bookmarks?list=Morning", "", nil, 200)); len(named.Items) != 1 {
		t.Fatalf("renamed collection = %+v", named)
	}
	request(t, f, "DELETE", r+"/collections/Morning", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 1 || items[0].List != "Saved" {
		t.Fatalf("after deleting the collection = %+v", items)
	}
	request(t, f, "PUT", r+"/bookmarks/post/heron1?list=Dawn", heron, nil, 204).Body.Close()
	request(t, f, "DELETE", r+"/bookmarks/post/heron1", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 0 {
		t.Fatalf("removing a post should take it out of every collection: %+v", items)
	}
	request(t, f, "PUT", r+"/bookmarks/post/owl1", strings.NewReplacer("heron1", "owl1", "birds", "owls").Replace(heron), nil, 204).Body.Close()
	request(t, f, "PUT", r+"/bookmarks/subreddit/owls", "", nil, 204).Body.Close()
	if items = list().Items; len(items) != 0 {
		t.Fatalf("a blocked subreddit's saved posts should stay unlisted: %+v", items)
	}
}
