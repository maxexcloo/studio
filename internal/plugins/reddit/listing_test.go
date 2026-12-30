package reddit

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestFeedPathsFollowRedlibsRoutes(t *testing.T) {
	for path, want := range map[string]string{
		"/":                                   "/.rss",
		"/top?t=week":                         "/top.rss?t=week",
		"/r/pics":                             "/r/pics.rss",
		"/r/pics+EarthPorn/top?t=week&x=1":    "/r/pics+EarthPorn/top.rss?t=week",
		"/user/spez/submitted?sort=new":       "/user/spez/submitted.rss?sort=new",
		"/u/spez":                             "/user/spez/submitted.rss",
		"/search?q=lake+view&sort=top&t=week": "/search.rss?q=lake+view&sort=top&t=week",
		"/r/pics/search?q=fox&restrict_sr=on": "/r/pics/search.rss?q=fox&restrict_sr=on",
	} {
		if route, query, ok := listingPath(path, ""); !ok || route+".rss"+query != want {
			t.Errorf("listingPath(%q) = %q, %q, %v; want %q", path, route, query, ok, want)
		}
	}
	if _, query, _ := listingPath("/r/pics/new", "t3_abc123"); query != "?after=t3_abc123" {
		t.Errorf("after = %q", query)
	}
	for _, path := range []string{"/r/pics/comments/abc", "/settings", "/search", "https://reddit.com/r/pics", "/r/pics/about"} {
		if _, _, ok := listingPath(path, ""); ok {
			t.Errorf("listingPath(%q) was accepted", path)
		}
	}
	if _, _, ok := listingPath("/r/pics", "abc"); ok {
		t.Error("a malformed after was accepted")
	}
}

func TestSearchesGoOnThroughShorterRangesThenOtherSorts(t *testing.T) {
	slices := []string{}
	for n := 0; ; n++ {
		path, ok := searchSlice("/r/pics/search?q=fox&restrict_sr=on&sort=top&t=week", n)
		if !ok {
			break
		}
		slices = append(slices, path)
	}
	if len(slices) != 12 || slices[0] != "/r/pics/search?q=fox&restrict_sr=on&sort=top&t=day" ||
		slices[2] != "/r/pics/search?q=fox&restrict_sr=on&sort=relevance&t=week" || !strings.Contains(slices[11], "sort=new") {
		t.Errorf("slices = %d %q", len(slices), slices)
	}
	if _, ok := searchSlice("/r/pics/top?t=week", 0); ok {
		t.Error("a listing was sliced as a search")
	}
}

func TestFeedsListPostsWithTheirMedia(t *testing.T) {
	file, err := os.Open("testdata/listing.rss")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	page, _, err := readFeed(file)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 5 || page.Next != "t3_"+page.Items[4].ID {
		t.Fatalf("posts = %d, next = %q; want five posts and the page after the last", len(page.Items), page.Next)
	}
	if text := page.Items[3]; len(text.Media) != 0 || !strings.Contains(text.Text, "head hunted") {
		t.Errorf("text post = %+v", text)
	}
	page.Items = slices.DeleteFunc(page.Items, func(p post) bool { return len(p.Media) == 0 })
	image, gallery, video := page.Items[0], page.Items[1], page.Items[2]
	if image.ID != "1yeqa2g" || image.Subreddit != "EarthPorn" || image.Author != "jwoeste" || image.Created == 0 ||
		len(image.Media) != 1 || image.Media[0].Path != "/img/df4kcustg16i1.jpeg" ||
		image.Media[0].File != "/api/plugins/reddit/file/img/df4kcustg16i1.jpeg" ||
		image.Media[0].Thumbnail != "/api/plugins/reddit/thumb?edge=1280&path=%2Fimg%2Fdf4kcustg16i1.jpeg" {
		t.Errorf("image post = %+v", image)
	}
	if len(gallery.Media) != 2 || gallery.Media[1].Kind != "image" ||
		gallery.Media[1].Path != "/preview/pre/g4iwfhiewb5i1.jpeg?width=3021&format=pjpg&auto=webp&s=652356f212cb0eaa7d3e9fec1a990735a0c5b553" {
		t.Errorf("gallery post = %+v", gallery.Media)
	}
	clip := video.Media[0]
	if len(video.Media) != 1 || clip.Kind != "video" || clip.Stream == "" || clip.Thumbnail == "" ||
		clip.File != "/api/plugins/reddit/file"+clip.Path {
		t.Errorf("video post = %+v", video.Media)
	}
	gif := page.Items[3].Media[0]
	if gif.Kind != "video" || gif.Path != "/redgifs/examplegifid" || gif.File != "/api/plugins/reddit/file/redgifs/examplegifid" ||
		gif.Thumbnail == "" || !filePath.MatchString(gif.Path) {
		t.Errorf("redgifs post = %+v", gif)
	}
}

func TestAPostsFeedHoldsThePostAndItsComments(t *testing.T) {
	file, err := os.Open("testdata/post.rss")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	page, comments, err := readFeed(file)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 1 || page.Items[0].ID != "1ybrmel" || len(page.Items[0].Media) != 2 {
		t.Fatalf("post = %+v", page.Items)
	}
	if len(comments) != 2 || comments[0].Author != "sharthunter" || comments[0].Created == 0 ||
		!strings.Contains(comments[0].Body, "<p>") {
		t.Fatalf("comments = %+v", comments)
	}
}

func TestRedlibsSameHostRedirectIsFollowed(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "elsewhere") }))
	defer other.Close()
	redlib := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redgifs/id":
			http.Redirect(w, r, "/redgifs/Name.mp4", http.StatusFound)
		case "/redgifs/Name.mp4":
			io.WriteString(w, "video")
		default:
			http.Redirect(w, r, other.URL, http.StatusFound)
		}
	}))
	defer redlib.Close()
	client, err := remote.New(redlib.URL, "", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	body, err := client.Download(context.Background(), redlib.URL+"/redgifs/id", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	if got, _ := io.ReadAll(body); string(got) != "video" {
		t.Errorf("followed body = %q", got)
	}
	if _, err := client.Download(context.Background(), redlib.URL+"/away", nil); err == nil {
		t.Error("a redirect to another host was followed")
	}
}

func TestShareLinksResolveToTheirPost(t *testing.T) {
	redlib := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/r/birds/s/AbC123":
			http.Redirect(w, r, "/r/birds/comments/heron1/a_heron/", http.StatusFound)
		case "/r/birds/s/ToBlocked":
			http.Redirect(w, r, "/r/secret/comments/hidden1/a_post/", http.StatusFound)
		default:
			io.WriteString(w, "no redirect")
		}
	}))
	defer redlib.Close()
	s, err := newService(plugin.Services{Context: context.Background()}, settings{Redlib: redlib.URL, Blocked: []string{"secret"}})
	if err != nil {
		t.Fatal(err)
	}
	for query, want := range map[string]string{
		"subreddit=birds&code=AbC123":    `{"id":"heron1","subreddit":"birds"}`,
		"subreddit=birds&code=ToBlocked": "Reddit has no post",
		"subreddit=secret&code=AbC123":   "Reddit has no post",
		"subreddit=birds&code=nope":      "Reddit has no post",
		"subreddit=bi/rds&code=AbC12":    "Choose a Reddit share link",
	} {
		rec := httptest.NewRecorder()
		plugin.Handle(s.share).Serve(rec, httptest.NewRequest("GET", "/share?"+query, nil), accounts.Account{})
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("share(%q) = %d %s; want %s", query, rec.Code, rec.Body.String(), want)
		}
	}
}

func TestValidPathRejectsTraversal(t *testing.T) {
	for _, bad := range []string{
		"/img/../secret",
		"/img/%2e%2e/secret",
		"/vid/a/../../b",
		"/hls/./a.m3u8",
		`/img/a\b.jpg`,
	} {
		if validPath(mediaPath, bad) || validPath(filePath, bad) {
			t.Errorf("validPath accepted traversal %q", bad)
		}
	}
	if !validPath(mediaPath, "/img/a..b.jpg") || !validPath(filePath, "/hls/abc/HLSPlaylist.m3u8") {
		t.Error("validPath rejected normal path")
	}
}

func TestPostLinksNameTheirPost(t *testing.T) {
	for path, id := range map[string]string{
		"/r/pics/comments/abc1/a_title/": "abc1", "/comments/abc1": "abc1", "/gallery/abc1": "abc1",
		"/user/robin/comments/abc1/a_title/": "abc1", "/u/robin/comments/abc1": "abc1", "/r/pics/": "",
	} {
		found := ""
		if match := redditLink.FindStringSubmatch(path); match != nil {
			found = match[2]
		}
		if found != id {
			t.Errorf("%s names post %q, want %q", path, found, id)
		}
	}
}
