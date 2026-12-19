package reddit

import (
	"strings"
	"testing"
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
