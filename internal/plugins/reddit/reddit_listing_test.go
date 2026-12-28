package reddit_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

func TestRedditListsRedlibPagesAndShowsTheirMedia(t *testing.T) {
	t.Parallel()
	feed, err := os.ReadFile("testdata/listing.rss")
	if err != nil {
		t.Fatal(err)
	}
	thread, err := os.ReadFile("testdata/post.rss")
	if err != nil {
		t.Fatal(err)
	}
	picture, err := os.ReadFile("../../radiancefake/testdata/image.png")
	if err != nil {
		t.Fatal(err)
	}
	asked, sorted := make(chan string, 8), make(chan string, 8)
	redlib := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/r/pics+earthporn/top.rss":
			asked <- r.URL.RawQuery
			w.Header().Set("Content-Type", "application/rss+xml")
			w.Write(feed)
		case r.URL.Path == "/r/pics/comments/1ybrmel.rss":
			w.Header().Set("Content-Type", "application/rss+xml")
			w.Write(thread)
		case r.URL.Path == "/r/pics/comments/1ybrmel":
			// The post's page, which threads its comments in the order asked; missing, the feed's stand.
			sorted <- r.URL.RawQuery
			w.WriteHeader(404)
		case r.URL.Path == "/img/ai.png":
			text := "parameters\x00a moth at a lamp\nSteps: 9, Seed: 5, Model: sdxl"
			w.Write([]byte("\x89PNG\r\n\x1a\n\x00\x00\x00" + string(rune(len(text))) + "tEXt" + text + "\x00\x00\x00\x00"))
		case r.URL.Path == "/preview/pre/9og4jgiewb5i1.jpeg":
			// A WebP of 300 × 200 px, small enough for Studio to keep as it came.
			w.Header().Set("Content-Type", "image/webp")
			w.Write([]byte("RIFF\x16\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x00\x00\x00\x00\x2b\x01\x00\xc7\x00\x00"))
		case strings.HasPrefix(r.URL.Path, "/img/"):
			w.Header().Set("Content-Type", "image/png")
			http.ServeContent(w, r, "picture.png", time.Time{}, strings.NewReader(string(picture)))
		default:
			w.Header().Set("Content-Type", "text/html")
			w.WriteHeader(404)
			io.WriteString(w, "<script>Redlib's error page</script>")
		}
	}))
	defer redlib.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
		map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{
			"redlib-url": redlib.URL, "redlib-link-url": "https://redlib.example/"}}})
	const r = "/api/plugins/reddit"

	type item struct {
		ID    string
		Media []struct{ Kind, Path, File, Thumbnail string }
	}
	page := apitest.ReadJSON[struct {
		Items []item
		Next  string
	}](t, apitest.Request(t, f, "GET", r+"/listing?path=%2Fr%2Fpics%2Bearthporn%2Ftop%3Ft%3Dweek&after=t3_abc", "", nil, 200))
	if query := <-asked; query != "after=t3_abc&t=week" {
		t.Fatalf("Redlib was asked for %q", query)
	}
	if len(page.Items) != 5 || page.Items[0].Media[0].File != r+"/file/img/df4kcustg16i1.jpeg" {
		t.Fatalf("listing = %+v", page)
	}
	apitest.Request(t, f, "GET", r+"/listing?path=%2Fsettings", "", nil, 400).Body.Close()
	type found struct {
		Metadata *struct{ Tool, Prompt, Seed string }
	}
	if meta := apitest.ReadJSON[found](t, apitest.Request(t, f, "GET", r+"/metadata?path=%2Fimg%2Fai.png", "", nil, 200)); meta.Metadata == nil ||
		meta.Metadata.Tool != "Automatic1111" || meta.Metadata.Prompt != "a moth at a lamp" || meta.Metadata.Seed != "5" {
		t.Fatalf("metadata = %+v", meta)
	}
	if plain := apitest.ReadJSON[found](t, apitest.Request(t, f, "GET", r+"/metadata?path=%2Fimg%2Fdf4kcustg16i1.jpeg", "", nil, 200)); plain.Metadata != nil {
		t.Fatalf("a picture without metadata = %+v", plain.Metadata)
	}
	if site := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "GET", r+"/site", "", nil, 200)); site["redlibUrl"] != "https://redlib.example" {
		t.Fatalf("site = %v", site)
	}

	shown := apitest.ReadJSON[struct {
		Post struct {
			ID       string
			Comments int
		}
		Comments []struct{ Author, Body string }
	}](t, apitest.Request(t, f, "GET", r+"/posts/1ybrmel?subreddit=pics", "", nil, 200))
	if shown.Post.ID != "1ybrmel" || shown.Post.Comments != 2 || len(shown.Comments) != 2 || shown.Comments[0].Author != "sharthunter" {
		t.Fatalf("post = %+v", shown)
	}
	apitest.Request(t, f, "GET", r+"/posts/1ybrmel?subreddit=..%2Fx", "", nil, 400).Body.Close()
	if query := <-sorted; query != "" {
		t.Fatalf("best comments asked Redlib for %q", query)
	}
	apitest.Request(t, f, "GET", r+"/posts/1ybrmel?subreddit=pics&sort=new", "", nil, 200).Body.Close()
	if query := <-sorted; query != "sort=new" {
		t.Fatalf("newest comments asked Redlib for %q", query)
	}
	apitest.Request(t, f, "GET", r+"/posts/1ybrmel?subreddit=pics&sort=random", "", nil, 400).Body.Close()

	part := apitest.Request(t, f, "GET", page.Items[0].Media[0].File, "", map[string]string{"Range": "bytes=0-9"}, 206)
	body, _ := io.ReadAll(part.Body)
	part.Body.Close()
	if string(body) != string(picture[:10]) || part.Header.Get("Content-Type") != "image/png" ||
		!strings.Contains(part.Header.Get("Cache-Control"), "max-age") {
		t.Fatalf("file range = %q %v", body, part.Header)
	}
	apitest.Request(t, f, "GET", r+"/file/vid/missing/CMAF/480.mp4", "", nil, 502).Body.Close()
	apitest.Request(t, f, "GET", r+"/file/settings", "", nil, 400).Body.Close()

	thumb := apitest.Request(t, f, "GET", page.Items[0].Media[0].Thumbnail, "", nil, 200)
	defer thumb.Body.Close()
	if thumb.Header.Get("Content-Type") != "image/webp" {
		t.Fatalf("thumbnail type = %q", thumb.Header.Get("Content-Type"))
	}
	// Once its still is kept, the listing says a picture's shape.
	gallery := slices.IndexFunc(page.Items, func(i item) bool { return len(i.Media) > 1 })
	apitest.Request(t, f, "GET", page.Items[gallery].Media[0].Thumbnail, "", nil, 200).Body.Close()
	again := apitest.ReadJSON[struct {
		Items []struct{ Media []struct{ Shape float64 } }
	}](t, apitest.Request(t, f, "GET", r+"/listing?path=%2Fr%2Fpics%2Bearthporn%2Ftop%3Ft%3Dweek&after=t3_abc", "", nil, 200))
	if again.Items[gallery].Media[0].Shape != 1.5 {
		t.Fatalf("a kept still's shape = %v, want 1.5", again.Items[gallery].Media[0].Shape)
	}
}
