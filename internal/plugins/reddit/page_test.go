package reddit

import (
	"strings"
	"testing"

	"golang.org/x/net/html"
)

func TestPagesAddWhatTheFeedLeavesOut(t *testing.T) {
	page, err := readPage(strings.NewReader(`<div id="posts">
<div class="post" id="heron1"><p class="post_header"><a class="post_subreddit" href="/r/birds">r/birds</a></p>
<h2 class="post_title"><a class="post_flair" href="#"><span>Photo</span></a><a href="/r/birds/comments/heron1/a/">A heron</a> <small class="nsfw">NSFW</small> <small class="spoiler">Spoiler</small></h2>
<video class="post_media_video short" width="720" height="1280"></video>
<div class="post_score" title="2035">2.0k</div><a class="post_comments" title="17 comments">17 comments</a></div>
<div class="post" id="link2"><a class="post_thumbnail" href="https://example.org/birds"><img src="/preview/external-pre/b.jpeg?width=140&#38;s=1"/></a>
<div class="post_score" title="Hidden">•</div></div></div>
<footer><a href="?sort=top&t=week&after=t3_link2" accesskey="N">NEXT</a></footer>
<div id="sub_meta"><img id="sub_icon" src="/style/t5_1/styles/icon.png?width=64&#38;s=1"><p id="sub_name">r/birds</p><p id="sub_description">Birds &amp; more</p>
<div id="sub_details"><label>Members</label><div title="23683771">23m</div></div></div>`))
	if err != nil {
		t.Fatal(err)
	}
	heron, link := page.posts["heron1"], page.posts["link2"]
	if heron.score == nil || *heron.score != 2035 || heron.comments != 17 || !heron.nsfw || !heron.spoiler || heron.flair != "Photo" ||
		heron.width != 720 || heron.height != 1280 {
		t.Errorf("heron = %+v", heron)
	}
	if link.score != nil || link.link != "https://example.org/birds" || link.preview != "/preview/external-pre/b.jpeg?width=140&s=1" {
		t.Errorf("link = %+v", link)
	}
	if page.next != "t3_link2" {
		t.Errorf("next = %q", page.next)
	}
	if page.about == nil || *page.about != (subredditInfo{Name: "birds", Description: "Birds & more", Icon: "/api/plugins/reddit/file/style/t5_1/styles/icon.png?width=64&s=1", Members: 23683771}) {
		t.Errorf("about = %+v", page.about)
	}
}

func TestUserPagesSayWhoTheyAre(t *testing.T) {
	page, err := readPage(strings.NewReader(`<aside><div class="panel" id="user"><img id="user_icon" src="/preview/pre/snoovatar/avatars/robin-headshot.png?auto=webp&amp;s=1">
<h1 id="user_title">Robin</h1><p id="user_name">u/robin</p><div id="user_description">I photograph herons.</div>
<div id="user_details"><label>Karma</label><label>Created</label><div>48213</div><div>Mar 02 '19</div></div></div></aside>`))
	if err != nil {
		t.Fatal(err)
	}
	if page.about == nil || *page.about != (subredditInfo{Name: "robin", Description: "I photograph herons.", Icon: "/api/plugins/reddit/file/img/snoovatar/avatars/robin-headshot.png", Karma: 48213}) {
		t.Errorf("about = %+v", page.about)
	}
}

func TestUserPagesListTheirCommentsWithTheirPosts(t *testing.T) {
	page, err := readPage(strings.NewReader(`<div id="posts"><div class="comment user-comment"><div class="comment_left">
<p class="comment_score" title="12">12</p></div><details class="comment_right" open><summary class="comment_data">
<a class="comment_link" href="/r/birds/comments/heron1/a_heron/#c1" title="A heron at dawn">A heron at dawn</a>
<span class="created" title="Dec 19 2026, 22:51:28 UTC">4m</span></summary><p class="comment_body"><div class="md"><p>Lovely light.</p></div></p></details></div></div>
<footer><a href="?sort=new&t=&after=t1_c1" accesskey="N">NEXT</a></footer>`))
	if err != nil {
		t.Fatal(err)
	}
	if len(page.comments) != 1 || page.next != "t1_c1" {
		t.Fatalf("page = %+v", page)
	}
	c := page.comments[0]
	if c.Post == nil || *c.Post != (commentedPost{ID: "heron1", Subreddit: "birds", Title: "A heron at dawn"}) ||
		c.Score == nil || *c.Score != 12 || c.Created != 1797720688 || !strings.Contains(c.Body, "Lovely light.") {
		t.Errorf("comment = %+v (post %+v)", c, c.Post)
	}
}

func TestPagesThreadComments(t *testing.T) {
	reply := func(author, class, body, replies string) string {
		return `<div class="comment"><p class="comment_score" title="4">4</p><details><summary><a class="comment_author ` + class + `">u/` + author +
			`</a><a class="created" title="Dec 19 2026, 22:51:28 UTC">4m</a></summary><div class="comment_body "><div class="md"><p>` + body +
			`</p></div></div><blockquote class="replies">` + replies + `</blockquote></details></div>`
	}
	page, err := readPage(strings.NewReader(reply("robin", "", "How?", reply("wren", "op", "Prompt: a heron at dawn", "")) + reply("finch", "", "Nice", "")))
	if err != nil {
		t.Fatal(err)
	}
	if len(page.comments) != 3 {
		t.Fatalf("comments = %+v", page.comments)
	}
	first, answer, last := page.comments[0], page.comments[1], page.comments[2]
	if first.Author != "robin" || first.Depth != 0 || first.Score == nil || *first.Score != 4 || first.Created != 1797720688 ||
		first.Body != `<div class="md"><p>How?</p></div>` {
		t.Errorf("first = %+v", first)
	}
	if answer.Depth != 1 || !answer.OP || promptIn(answer.Body) == nil || promptIn(answer.Body).Prompt != "a heron at dawn" {
		t.Errorf("answer = %+v", answer)
	}
	if last.Author != "finch" || last.Depth != 0 {
		t.Errorf("last = %+v", last)
	}
}

func TestImportsPreferTheOriginalOverAResizedPreview(t *testing.T) {
	for path, want := range map[string]string{
		"/preview/pre/abc123.png?width=640&s=1":      "/img/abc123.png",
		"/preview/external-pre/abc123.jpeg?width=64": "/preview/external-pre/abc123.jpeg?width=64",
		"/img/abc123.png":                            "/img/abc123.png",
	} {
		if got := original(path); got != want {
			t.Errorf("original(%q) = %q; want %q", path, got, want)
		}
	}
}

func TestPagesCarryAGallerysCaptions(t *testing.T) {
	page, err := readPage(strings.NewReader(`<div class="post highlighted"><div class="gallery">
<figure><a href="/img/a.jpg"><img src="/img/a.jpg"/></a><figcaption><p>Front view</p></figcaption></figure>
<figure><a href="/img/b.jpg"><img src="/img/b.jpg"/></a><figcaption><p></p></figcaption></figure></div></div>`))
	if err != nil {
		t.Fatal(err)
	}
	shown := post{Media: []postMedia{{Path: "/img/a.jpg"}, {Path: "/img/b.jpg"}}}
	shown.add(page.posts[""])
	if shown.Media[0].Caption != "Front view" || shown.Media[1].Caption != "" {
		t.Errorf("media = %+v", shown.Media)
	}
}

func TestSubredditStatusReadsRedlibsErrorPagesAndWalls(t *testing.T) {
	for body, want := range map[string]string{
		`<div id="error"><h1>r/birds has been banned from Reddit</h1></div>`: "banned",
		`<div id="error"><h1>r/birds is a private community</h1></div>`:      "private",
		`<div id="error"><h1>Reddit is having issues</h1></div>`:             "unknown",
		`<div id="wall"><h1>r/birds is quarantined</h1></div>`:               "restricted",
		`<div id="sub_meta"><p id="sub_name">r/Birds</p></div>`:              "available",
		`<main></main>`: "unknown",
	} {
		root, err := html.Parse(strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if got := subredditStatus(root, "birds"); got != want {
			t.Errorf("subredditStatus(%q) = %q; want %q", body, got, want)
		}
	}
}

func TestStreamsNameTheirPictureAndSound(t *testing.T) {
	picture, sound, ok := streamTracks("#EXTM3U\n" +
		`#EXT-X-MEDIA:URI="HLS_AUDIO_128.m3u8",TYPE=AUDIO,GROUP-ID="5",NAME="audio"` + "\n" +
		`#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="5"` + "\nHLS_360.m3u8\n" +
		`#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,AUDIO="5"` + "\nHLS_720.m3u8\n")
	if !ok || picture != "HLS_720.m3u8" || sound != "HLS_AUDIO_128.m3u8" {
		t.Errorf("tracks = %q, %q, %v", picture, sound, ok)
	}
	if _, _, ok := streamTracks("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n../other/HLS_720.m3u8\n"); ok {
		t.Error("a playlist outside the stream's folder was accepted")
	}
	whole := "#EXTM3U\n" + `#EXT-X-MAP:URI="CMAF_720.mp4",BYTERANGE="900@0"` + "\n#EXTINF:4.0,\n#EXT-X-BYTERANGE:1000@900\nCMAF_720.mp4\n#EXT-X-ENDLIST\n"
	if file, ok := trackFile(whole); !ok || file != "CMAF_720.mp4" {
		t.Errorf("trackFile = %q, %v", file, ok)
	}
	if _, ok := trackFile(strings.Replace(whole, "CMAF_720.mp4\n#EXT-X-ENDLIST", "part2.mp4\n#EXT-X-ENDLIST", 1)); ok {
		t.Error("a track in several files was accepted")
	}
}

func TestCrosspostHTMLMediaFillsWhenRSSHasNone(t *testing.T) {
	page, err := readPage(strings.NewReader(`<div class="post" id="xp1">
<div class="crosspost"><a class="post_media_image" href="/img/heron.png"><img src="/preview/pre/heron.png"/></a></div></div>`))
	if err != nil {
		t.Fatal(err)
	}
	shown := post{ID: "xp1"}
	shown.add(page.posts["xp1"])
	if len(shown.Media) != 1 || shown.Media[0].Kind != "image" || shown.Media[0].Path != "/img/heron.png" {
		t.Fatalf("crosspost media = %+v", shown.Media)
	}
	if got := clampText("héron", 4); got != "hér" {
		t.Errorf("clampText UTF-8 = %q; want hér", got)
	}
}
