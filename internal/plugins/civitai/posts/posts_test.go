package posts

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/migrations"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// fixture is a Studio account with pictures, beside a fake Civitai account its key may do anything on.
type fixture struct {
	*civitaitest.Fixture
	s   *Service
	key string
}

func newFixture(t *testing.T) *fixture {
	f := &fixture{Fixture: civitaitest.New(t), key: "good"}
	if err := f.Services.Store.MigratePlugin(t.Context(), "library", migrations.Files); err != nil {
		t.Fatal(err)
	}
	files, err := media.New(filepath.Join(f.Services.DataDir, "media"), f.Services.Store, events.New())
	if err != nil {
		t.Fatal(err)
	}
	f.Services.Media = files
	at := site.New(f.Services, f.Client, "")
	at.Connected = func(context.Context, int64) (string, error) { return f.key, nil }
	at.Download = http.DefaultClient
	f.s = New(f.Services, at, func(fn func()) { go fn() })
	f.s.pause = time.Millisecond
	f.Civitai.Scope = fullAccess
	return f
}

// picture stores a picture whose file holds its prompt, as Studio's and others' do.
func (f *fixture) picture(m items.Media) int64 {
	f.T.Helper()
	var file bytes.Buffer
	if err := png.Encode(&file, image.NewGray(image.Rect(0, 0, 8, 8))); err != nil {
		f.T.Fatal(err)
	}
	m.AccountID, m.Kind, m.MIME, m.Width, m.Height, m.Verdict, m.Model = f.Account.ID, "image", "image/png", 8, 8, "neutral", "fixture"
	m.Prompt = "a gum tree at dusk"
	stored, err := f.s.Media.Ingest(f.T.Context(), rand.Text(), media.Input{Body: media.WithParameters(io.NopCloser(&file), "a gum tree at dusk"), Record: m})
	if err != nil {
		f.T.Fatal(err)
	}
	return stored.ID
}

// draft makes a draft and waits for it.
func (f *fixture) draft(in draftForm) (Post, error) {
	f.T.Helper()
	p, done, err := f.s.start(f.T.Context(), f.Account, in)
	if err != nil {
		return p, err
	}
	<-done
	p, err = f.s.post(f.T.Context(), f.Account.ID, p.ID)
	if err != nil {
		f.T.Fatal(err)
	}
	return p, nil
}

func (f *fixture) want(what string, p Post, err error, state State, on int) {
	f.T.Helper()
	if err != nil || p.State != state || len(f.Civitai.Posts) != on {
		f.T.Fatalf("%s: %+v, %v, with %d on Civitai; want %s with %d", what, p, err, len(f.Civitai.Posts), state, on)
	}
}

func (f *fixture) refused(what string, err error, words string) {
	f.T.Helper()
	if err == nil || !strings.Contains(err.Error(), words) {
		f.T.Fatalf("%s: got %v, want %q", what, err, words)
	}
}

func TestADraftTakesCleanFilesAndThePromptOnlyIfAsked(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.Exec("INSERT INTO library_items(owner_id,kind,id,name,description,data,version,uncensored) VALUES (0,'loras','ink','Ink','','{\"modelId\":5,\"versionId\":55}',1,0)")
	seed, steps := provenance.Seed(42), int64(9)
	a := f.picture(items.Media{Settings: provenance.Settings{Seed: &seed, Steps: &steps, Negative: "blurry",
		LoRAs: []provenance.LoRA{{Name: "ink", Strength: 0.8}, {Name: "mine", Strength: 1}}}})
	b := f.picture(items.Media{})
	p, err := f.draft(draftForm{Media: []int64{b, a}, Title: " Dusk ", Description: "One <two>\nthree", Prompts: true})
	f.want("with prompts", p, err, draft, 1)
	post := f.Civitai.Posts[p.civitai]
	if post.Published || post.Title != "Dusk" || post.Detail != "<p>One &lt;two&gt;<br>three</p>" || !strings.HasSuffix(p.URL, "/edit") {
		t.Fatalf("Civitai has %+v at %s", post, p.URL)
	}
	meta, _ := json.Marshal(post.Images[1]["meta"])
	if want := `{"civitaiResources":[{"modelVersionId":55,"type":"lora","weight":0.8}],"negativePrompt":"blurry","prompt":"a gum tree at dusk","seed":42,"steps":9}`; strings.Replace(string(meta), `"Model":"fixture",`, "", 1) != want {
		t.Errorf("the second item went with %s", meta)
	}
	_, err = f.draft(draftForm{Media: []int64{a, b}, Prompts: true})
	f.refused("the same items again", err, "on Civitai already")
	p, err = f.draft(draftForm{Media: []int64{a}})
	f.want("without prompts", p, err, draft, 2)
	if sent := f.Civitai.Posts[p.civitai].Images[0]; sent["meta"] != nil {
		t.Errorf("a prompt went though it was off: %v", sent)
	}
	if len(f.Civitai.Files) != 3 {
		t.Errorf("%d files arrived", len(f.Civitai.Files))
	}
	for _, file := range f.Civitai.Files {
		if file.Mime != "image/png" || bytes.Contains(file.Data, []byte("gum tree")) {
			t.Error("a file went with the prompt in it")
		}
	}
}

func TestNoticesAreSaidFirst(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	imported := f.picture(items.Media{Origin: "upload"})
	plain := f.picture(items.Media{})
	edited := f.picture(items.Media{ParentID: &imported})
	again := f.picture(items.Media{Settings: provenance.Settings{References: []provenance.Reference{{ID: edited, Role: "reference"}}}})
	own := f.picture(items.Media{ParentID: &plain})
	hidden := f.picture(items.Media{})
	f.Exec("UPDATE media SET hidden=1 WHERE id=?", hidden)
	_, notices, err := f.s.choose(t.Context(), f.Account.ID, []int64{imported, plain, edited, again, own, hidden})
	got, _ := json.Marshal(notices)
	want, _ := json.Marshal(PostNotices{Hidden: []int64{hidden}, References: []int64{edited, again}, Imported: []int64{imported}})
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("got %s, %v; want %s", got, err, want)
	}
	_, err = f.draft(draftForm{Media: []int64{again}})
	f.refused("unaccepted", err, "may show someone")
	if len(f.Civitai.Files) > 0 {
		t.Fatal("a file went before the person was told")
	}
	p, err := f.draft(draftForm{Media: []int64{again}, Accepted: true})
	f.want("accepted", p, err, draft, 1)
}

func TestAKeyIsCheckedBeforeAnythingIsSent(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	id := f.picture(items.Media{})
	for _, c := range []struct {
		scope              int64
		status, key, words string
	}{{32, "", "good", "can't add posts"}, {fullAccess, "muted", "good", "stopped this account"}, {fullAccess, "", "", "Connect your Civitai"}, {fullAccess, "", "bad", "refused the key"}} {
		f.Civitai.Scope, f.Civitai.Status, f.key = c.scope, c.status, c.key
		_, err := f.draft(draftForm{Media: []int64{id}})
		f.refused(c.words, err, c.words)
	}
	if len(f.Civitai.Files) > 0 {
		t.Fatal("a file went with a key that can't post")
	}
}

func TestAFailureLeavesNoPostAndNeverMakesTwo(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	in := draftForm{Media: []int64{f.picture(items.Media{}), f.picture(items.Media{})}}
	f.Civitai.FailUploads = true
	p, err := f.draft(in)
	f.want("an upload failing", p, err, failed, 0)
	f.Civitai.FailUploads, f.Civitai.Create = false, "refuse"
	p, err = f.draft(in)
	f.want("a post refused", p, err, failed, 0)
	f.Civitai.Create = "part"
	p, err = f.draft(in)
	f.want("half a post", p, err, failed, 0)
	// Nothing was found, which proves nothing yet: it isn't sent again until that is settled.
	f.Civitai.Create = "never"
	p, err = f.draft(in)
	f.want("no answer", p, err, unsure, 0)
	_, err = f.draft(in)
	f.refused("a retry while unsure", err, "can't tell")
	_, err = f.s.Refresh(t.Context(), f.Account, postRef{p.ID})
	f.refused("a look too soon", err, "ten minutes")
	f.Exec("UPDATE civitai_posts SET created_at=1 WHERE id=?", p.ID)
	p, err = f.s.Refresh(t.Context(), f.Account, postRef{p.ID})
	f.want("a look later", p, err, failed, 0)
	f.Civitai.Create = "lost"
	p, err = f.draft(in)
	f.want("an answer lost", p, err, draft, 1)
	if got := f.Civitai.Calls["post.createWithImages"]; got != 4 {
		t.Errorf("Civitai was asked for a post %d times", got)
	}
	list, err := f.s.List(t.Context(), f.Account, plugin.None{})
	if err != nil || len(list.Items) != 1 {
		t.Errorf("Studio keeps %+v, %v", list, err)
	}
}

func TestAKeyThatSeesNoDraftsSaysSo(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.Civitai.Scope = 32 | mediaWrite
	f.Civitai.Create = "lost"
	p, err := f.draft(draftForm{Media: []int64{f.picture(items.Media{})}})
	f.want("an answer lost", p, err, unsure, 1)
	if !strings.Contains(p.Problem, "can't see drafts") {
		t.Errorf("it says %q", p.Problem)
	}
	if _, err := f.s.Delete(t.Context(), f.Account, postRef{p.ID}); err != nil || len(f.Civitai.Posts) != 1 {
		t.Errorf("forgetting it: %v, with %d on Civitai", err, len(f.Civitai.Posts))
	}
	p, err = f.draft(draftForm{Media: []int64{f.picture(items.Media{})}})
	f.want("an answer", p, err, draft, 2)
	_, err = f.s.Delete(t.Context(), f.Account, postRef{p.ID})
	f.refused("deleting", err, "can't delete")
}

func TestPublishingAndDeleting(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	first, err := f.draft(draftForm{Media: []int64{f.picture(items.Media{})}})
	f.want("the first", first, err, draft, 1)
	second, err := f.draft(draftForm{Media: []int64{f.picture(items.Media{})}})
	f.want("the second", second, err, draft, 2)
	f.key = "other"
	_, err = f.s.PublishDraft(t.Context(), f.Account, postRef{first.ID})
	f.refused("another account's key", err, "painter's")
	f.key = "good"
	if p, err := f.s.PublishDraft(t.Context(), f.Account, postRef{first.ID}); err != nil || p.State != published || strings.HasSuffix(p.URL, "/edit") || !f.Civitai.Posts[first.civitai].Published {
		t.Fatalf("publishing: %+v, %v", p, err)
	}
	_, err = f.s.Delete(t.Context(), f.Account, postRef{first.ID})
	f.refused("deleting what is published", err, "Delete it on Civitai")
	if _, err := f.s.Delete(t.Context(), f.Account, postRef{second.ID}); err != nil || f.Civitai.Posts[second.civitai] != nil {
		t.Fatalf("deleting: %v", err)
	}
	// One published, or deleted, on Civitai itself.
	third, err := f.draft(draftForm{Media: []int64{f.picture(items.Media{})}})
	f.want("the third", third, err, draft, 2)
	f.Civitai.Posts[third.civitai].Published = true
	_, err = f.s.Delete(t.Context(), f.Account, postRef{third.ID})
	f.refused("deleting what was published there", err, "since")
	f.want("what was published there", third, nil, draft, 2)
	delete(f.Civitai.Posts, third.civitai)
	if p, err := f.s.Refresh(t.Context(), f.Account, postRef{third.ID}); err != nil || p.State != failed {
		t.Fatalf("a post gone from Civitai: %+v, %v", p, err)
	}
	if _, err := f.s.post(t.Context(), f.Account.ID, third.ID); err == nil {
		t.Error("a post gone from Civitai is kept")
	}
}

func TestPostsStudioStoppedDuringAreSettled(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.Exec("INSERT INTO civitai_posts(id,account_id,username,media,state,created_at) VALUES (1,?,'painter','[1]','sending',1)", f.Account.ID)
	if err := f.s.Recover(t.Context()); err != nil {
		t.Fatal(err)
	}
	f.Exec(`INSERT INTO civitai_posts(id,account_id,username,media,uploads,state,created_at) VALUES (2,?,'painter','[1]','["file"]','sending',1)`, f.Account.ID)
	if err := f.s.Recover(t.Context()); err != nil {
		t.Fatal(err)
	}
	list, err := f.s.List(t.Context(), f.Account, plugin.None{})
	if err != nil || len(list.Items) != 2 || list.Items[0].State != unsure || list.Items[1].State != failed {
		t.Fatalf("got %+v, %v", list, err)
	}
}

func TestTheToolPublishesOnlyWhenAsked(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	tool := f.s.Tool()
	for raw, held := range map[string]bool{`{"action":"draft","ids":[1]}`: false, `{"action":"draft","ids":[1],"accepted":true}`: true,
		`{"action":"publish","post":1}`: true, `{"action":"delete","post":1}`: true, `{"action":"list"}`: false} {
		if tool.Asks(json.RawMessage(raw)) != held {
			t.Errorf("%s: held is %t", raw, !held)
		}
	}
	raw, _ := json.Marshal(map[string]any{"action": "draft", "ids": []int64{f.picture(items.Media{})}})
	made, err := tool.Call(t.Context(), f.Account, raw)
	p, _ := made.(Post)
	f.want("the tool's draft", p, err, draft, 1)
	if f.Civitai.Posts[p.civitai].Published || f.Civitai.Posts[p.civitai].Images[0]["meta"] == nil {
		t.Errorf("the tool made %+v", f.Civitai.Posts[p.civitai])
	}
}

func TestAClipGoesWithoutItsMetadata(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	path := filepath.Join(t.TempDir(), "clip.mp4")
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x64:duration=1:rate=5",
		"-c:v", "mpeg4", "-metadata", "comment=a gum tree at dusk", path).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	clip, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := f.s.Media.Ingest(t.Context(), "clip", media.Input{Body: clip, Record: items.Media{AccountID: f.Account.ID, Kind: "video",
		MIME: "video/mp4", Width: 64, Height: 64, Duration: 1, Verdict: "neutral", Model: "fixture"}})
	if err != nil {
		t.Fatal(err)
	}
	p, err := f.draft(draftForm{Media: []int64{stored.ID}})
	f.want("a clip", p, err, draft, 1)
	sent := f.Civitai.Posts[p.civitai].Images[0]
	file := f.Civitai.Files[sent["url"].(string)]
	if sent["type"] != "video" || file.Mime != "video/mp4" || len(file.Data) == 0 || bytes.Contains(file.Data, []byte("gum tree")) {
		t.Errorf("the clip went as %v, %d bytes of %s", sent, len(file.Data), file.Mime)
	}
	f.Exec("UPDATE media SET mime='video/quicktime' WHERE id=?", stored.ID)
	_, err = f.draft(draftForm{Media: []int64{stored.ID}, Again: true})
	f.refused("a clip Civitai doesn't take", err, "MP4 and WebM")
}
