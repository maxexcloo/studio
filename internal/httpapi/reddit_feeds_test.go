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
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{
			"redlib-embed-url": "https://redlib.example/r/pics", "redlib-url": "http://redlib.internal:8080"}}})
	const r = "/api/plugins/reddit"
	if site := readJSON[map[string]string](t, request(t, f, "GET", r+"/redlib", "", nil, 200)); site["redlibEmbedUrl"] != "https://redlib.example" {
		t.Fatalf("Redlib embed origin not exposed: %v", site)
	}
	request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"bad","name":"Bad","subreddits":["ok_name"],"user":"someone"}]}`, nil, 400).Body.Close()
	saved := readJSON[struct {
		Items []struct {
			ID, Name   string
			Subreddits []string
		}
	}](t, request(t, f, "PUT", r+"/feeds", `{"feeds":[{"id":"plants","name":"Plants","subreddits":["Eucalyptus","r/AustralianPlants","eucalyptus"]},{"id":"artist","name":"Artist","user":"fixture"}]}`, nil, 200))
	if len(saved.Items) != 2 || saved.Items[1].ID != "plants" || len(saved.Items[1].Subreddits) != 2 || saved.Items[1].Subreddits[0] != "australianplants" {
		t.Fatalf("feeds were not normalised: %+v", saved)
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
