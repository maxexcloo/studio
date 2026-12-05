package httpapi_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

func TestRedditFeedsAndSubredditStatus(t *testing.T) {
	var abouts atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/r/australianplants+eucalyptus/top.json":
			if r.URL.Query().Get("t") != "week" {
				http.Error(w, "missing period", 400)
				return
			}
			io.WriteString(w, `{"data":{"children":[{"data":{"id":"po12","title":"Gum","subreddit":"eucalyptus","url_overridden_by_dest":"https://i.redd.it/gum.png"}}],"after":"t3_next"}}`)
		case "/r/eucalyptus/about.json":
			abouts.Add(1)
			io.WriteString(w, `{"data":{"subreddit_type":"public"}}`)
		case "/r/gone/about.json":
			w.WriteHeader(404)
			io.WriteString(w, `{"reason":"banned","error":404}`)
		case "/r/hidden/about.json":
			w.WriteHeader(403)
			io.WriteString(w, `{"reason":"private","error":403}`)
		case "/r/edgy/about.json":
			w.WriteHeader(403)
			io.WriteString(w, `{"reason":"quarantined","quarantine_message":"","error":403}`)
		case "/r/nowhere/about.json":
			w.WriteHeader(404)
			io.WriteString(w, `{"message":"Not Found","error":404}`)
		case "/r/searched/about.json":
			io.WriteString(w, `{"kind":"Listing","data":{"children":[]}}`)
		case "/r/busy/about.json":
			w.WriteHeader(429)
			io.WriteString(w, `{"message":"Too Many Requests","error":429}`)
		case "/r/down/about.json":
			w.WriteHeader(503)
		case "/r/blocked/about.json":
			w.WriteHeader(401)
			io.WriteString(w, `{"message":"Unauthorized","error":401}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{"url": upstream.URL,
			"redlib-embed-url": "https://redlib.example/r/pics", "redlib-url": "https://reddit.example/"}}})
	const r = "/api/plugins/reddit"
	if site := readJSON[map[string]string](t, request(t, f, "GET", r+"/redlib", "", nil, 200)); site["redlibEmbedUrl"] != "https://redlib.example" ||
		site["redlibUrl"] != "https://reddit.example" {
		t.Fatalf("Redlib origins not exposed: %v", site)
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
	posts := readJSON[struct {
		Items []struct{ ID string }
		After string
	}](t, request(t, f, "GET", r+"/feeds/plants/posts?sort=top&period=week", "", nil, 200))
	if len(posts.Items) != 1 || posts.After != "t3_next" {
		t.Fatalf("feed did not list its subreddits together: %+v", posts)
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
	request(t, f, "GET", r+"/users/fixture?sort=rising", "", nil, 400).Body.Close()
	request(t, f, "DELETE", r+"/feeds/plants", "", nil, 204).Body.Close()
	request(t, f, "GET", r+"/feeds/plants/posts", "", nil, 404).Body.Close()
	for name, want := range map[string]string{"eucalyptus": "available", "gone": "banned", "hidden": "private", "edgy": "quarantined",
		"nowhere": "missing", "searched": "missing", "busy": "rate-limited", "down": "unavailable", "blocked": "unauthorised"} {
		for range 2 {
			status := readJSON[struct{ Status, Similar string }](t, request(t, f, "GET", r+"/subreddits/"+name+"/status", "", nil, 200))
			if status.Status != want || status.Similar == "" {
				t.Fatalf("%s: got %+v, want %s", name, status, want)
			}
		}
	}
	if abouts.Load() != 1 {
		t.Fatalf("subreddit status was not cached: %d requests", abouts.Load())
	}
}
