package httpapi_test

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/recentprompts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestGalleryUploadReviewAndExport(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("files", "fixture.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG))); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.URL+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.Client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 201 {
		data, _ := io.ReadAll(res.Body)
		res.Body.Close()
		t.Fatalf("upload returned %d: %s", res.StatusCode, data)
	}
	uploaded := apitest.ReadJSON[[]struct {
		Media *items.Media
		Error string
	}](t, res)
	if len(uploaded) != 1 || uploaded[0].Media == nil {
		t.Fatalf("file was not imported: %+v", uploaded)
	}
	item := *uploaded[0].Media
	if item.Origin != "upload" || item.Kind != "image" || item.Title != "fixture.png" {
		t.Fatalf("unexpected import: %+v", item)
	}
	// Uploads narrows by origin, and its Origin filter counts only what it holds.
	if got := apitest.IDs(t, f, "/api/media?uploads=true&origin=upload"); len(got) != 1 || len(apitest.IDs(t, f, "/api/media?uploads=true&origin=share")) != 0 {
		t.Fatalf("Uploads should narrow by origin: %v", got)
	}
	facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters?uploads=true&origin=share", "", nil, 200))
	if len(facets.Origins) != 1 || facets.Origins[0].Value != "upload" {
		t.Fatalf("Uploads' Origin filter should list the origins it holds, its own choice aside: %+v", facets.Origins)
	}
	itemPath := fmt.Sprint("/api/media/", item.ID)
	marked := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "PATCH", itemPath+"/marks",
		`{"viewed":true,"review":"reviewed"}`, nil, 200))
	if marked.ViewedAt == nil || marked.Review != "reviewed" {
		t.Fatalf("review marks not saved: %+v", marked)
	}
	c := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", "/api/gallery/collections",
		fmt.Sprintf(`{"name":"Fixture Collection","mediaIds":[%d]}`, item.ID), nil, 200))
	filter := "?origin=upload&review=reviewed&collection=" + c.ID + "&viewed=true"
	listed := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media"+filter, "", nil, 200))
	if len(listed.Items) != 1 || listed.Items[0].ID != item.ID {
		t.Fatalf("filter missed its item: %+v", listed)
	}
	days := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline"+filter, "", nil, 200))
	if len(days) != 1 || days[0].Items != 1 {
		t.Fatalf("timeline ignored filters: %+v", days)
	}
	ref := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", "/api/reference-assets/from-gallery", fmt.Sprintf(`{"mediaId":%d}`, item.ID), nil, 201))
	if ref.ID != item.ID {
		t.Fatal("reference changed the media identity")
	}
	if saved := apitest.References(t, f); !slices.Equal(saved, []int64{item.ID}) {
		t.Fatalf("saved references are %v", saved)
	}
	res = apitest.Request(t, f, "GET", fmt.Sprintf("/api/gallery/export?ids=%d", item.ID), "", nil, 200)
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(z.File) != 2 || z.File[0].Name != "manifest.json" {
		t.Fatalf("unexpected archive: %+v %v", z, err)
	}
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	prompt := "Recreate the fixture"
	recreated, _ := recreate(t, f, jobrequest.Reuse{Model: "fixture-image", Prompt: &prompt}, item.ID)
	if len(recreated) != 1 || recreated[0].ID == 0 || recreated[0].Status != "queued" ||
		recreated[0].Prompt != "Recreate the fixture" || recreated[0].ParentID == nil || *recreated[0].ParentID != item.ID {
		t.Fatalf("recreation did not return the persisted job: %+v", recreated)
	}
	apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", recreated[0].ID), "", nil, 200).Body.Close()
	deleted := apitest.ReadJSON[[]struct{ Error string }](t, apitest.Request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"ids":[%d],"action":"delete"}`, item.ID), nil, 200))
	if len(deleted) != 1 || deleted[0].Error != "" {
		t.Fatalf("bulk delete failed: %+v", deleted)
	}
	apitest.Request(t, f, "GET", itemPath, "", nil, 404).Body.Close()
}

func TestHeldJobsRetryAndPromptHistory(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	result := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"image","model":%q,"request":{"prompt":"fixture held"}}`, radiancefake.ImageModel), nil, 202))
	jobPath := fmt.Sprint("/api/jobs/", result.ID)
	moved := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "PATCH", "/api/queue/position", fmt.Sprintf(`{"ids":[%d],"position":0}`, result.ID), nil, 200))
	if len(moved) != 1 || moved[0].Status != "queued" || moved[0].Line != 1 {
		t.Fatalf("held job was started or not moved: %+v", moved)
	}
	cancelled := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/queue/groups/%d/cancel-waiting", result.GroupID), "", nil, 200))
	if len(cancelled) != 1 || cancelled[0].Status != "cancelled" || !cancelled[0].Retryable {
		t.Fatalf("waiting job not cancelled: %+v", cancelled)
	}
	retry := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", jobPath+"/retry", "", nil, 202))
	if retry.ID == result.ID || retry.Status != "queued" {
		t.Fatalf("retry did not create a held job: %+v", retry)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	done := apitest.EventOf(t, events, "job.done")
	if !strings.Contains(string(done.Data), fmt.Sprintf(`"id":%d`, retry.ID)) {
		t.Fatalf("wrong job completed: %s", done.Data)
	}
	// Recent Prompts is off by default, so jobs submitted before turning it on are not recorded.
	history := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 0 {
		t.Fatalf("prompt history recorded while off by default: %+v", history)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture held"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	apitest.EventOf(t, events, "prompt.changed")
	history = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 || history[0].Prompt != "fixture held" {
		t.Fatalf("wrong prompt history: %+v", history)
	}
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture recent"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	if changed := apitest.EventOf(t, events, "prompt.changed"); !strings.Contains(string(changed.Data), `"prompt":"fixture recent"`) {
		t.Fatalf("submitting a prompt did not update Recent: %s", changed.Data)
	}
	// The same prompt in another case counts as another use; the negative prompt keeps its own Recent.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"Fixture Recent ","negative":"blurry"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	apitest.EventOf(t, events, "prompt.changed")
	if recent := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?q=recent", "", nil, 200)); len(recent) != 1 || recent[0].Uses != 2 {
		t.Fatalf("a prompt differing only in case should count as one with two uses: %+v", recent)
	}
	negative := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?field=negative", "", nil, 200))
	if len(negative) != 1 || negative[0].Prompt != "blurry" {
		t.Fatalf("the negative prompt should have its own Recent: %+v", negative)
	}
	if liked := apitest.ReadJSON[recentprompts.PromptRecord](t, apitest.Request(t, f, "POST", "/api/prompts?field=negative", `{"prompt":"watermark"}`, nil, 200)); !liked.Pinned || liked.Uses != 0 {
		t.Fatalf("liking an unsent negative prompt should keep it liked: %+v", liked)
	}
	apitest.Request(t, f, "DELETE", "/api/prompts?field=negative", "", nil, 204).Body.Close()
	if negative = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?field=negative", "", nil, 200)); len(negative) != 1 || negative[0].Prompt != "watermark" {
		t.Fatalf("clearing the negative Recent should keep its likes alone: %+v", negative)
	}
	// Videos keep their own Recent: a prompt pinned there stays out of the images' and survives their Clear.
	apitest.Request(t, f, "POST", "/api/prompts?kind=video", `{"prompt":"fixture recent"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/prompts?kind=video", `{"prompt":"fixture clip"}`, nil, 200).Body.Close()
	if images := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?kind=image", "", nil, 200)); len(images) != 2 || images[0].Pinned || images[0].Uses != 2 {
		t.Fatalf("a video's pin reached the images' Recent: %+v", images)
	}
	apitest.Request(t, f, "GET", "/api/prompts?kind=upscale", "", nil, 400).Body.Close()
	apitest.Request(t, f, "PATCH", fmt.Sprint("/api/prompts/", history[0].ID), `{"pinned":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/prompts", "", nil, 204).Body.Close()
	history = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 || !history[0].Pinned {
		t.Fatal("clearing recent prompts removed a pin")
	}
	if videos := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?kind=video", "", nil, 200)); len(videos) != 2 || videos[0].Kind != "video" {
		t.Fatalf("videos should keep their own Recent: %+v", videos)
	}
	for _, body := range []string{`{"appearance":{"theme":"dark"}}`, `{"appearance":{"background":"warm"}}`, `{"promptHistory":"off"}`, `{"tileCaptions":"on"}`} {
		apitest.Request(t, f, "PATCH", "/api/preferences", body, nil, 400).Body.Close()
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false,"tileCaptions":"always"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"tileCaptions":null}`, nil, 200).Body.Close()
	prefs := apitest.ReadJSON[settings.Preferences](t, apitest.Request(t, f, "GET", "/api/preferences", "", nil, 200))
	if prefs.PromptHistory == nil || *prefs.PromptHistory || prefs.TileCaptions == nil || *prefs.TileCaptions != settings.TileShowAlways {
		t.Fatalf("preferences did not merge: %+v", prefs)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"appearance":{"accent":"teal","density":"compact","preset":"darkroom"}}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"appearance":{"density":null,"preset":"bloom"}}`, nil, 200).Body.Close()
	want := `"appearance":{"accent":"teal","density":"compact","preset":"bloom"}`
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "preferences.patched" && strings.Contains(string(ev.Data), want)
	})
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"private prompt"}}`, radiancefake.ImageModel), nil, 202).Body.Close()
	history = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 {
		t.Fatalf("disabled prompt history recorded a prompt: %+v", history)
	}
	sessions := apitest.ReadJSON[[]accounts.SessionDevice](t, apitest.Request(t, f, "GET", "/api/sessions", "", nil, 200))
	if len(sessions) != 1 || !sessions[0].Current || sessions[0].ID == "" {
		t.Fatalf("session inventory not usable: %+v", sessions)
	}
	me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	for _, hash := range []string{"other-phone", "other-laptop"} {
		if err := f.DB.Accounts.SaveSession(t.Context(), me.ID, hash, ""); err != nil {
			t.Fatal(err)
		}
	}
	if left := apitest.ReadJSON[[]accounts.SessionDevice](t, apitest.Request(t, f, "DELETE", "/api/sessions", "", nil, 200)); len(left) != 1 || left[0].ID != sessions[0].ID {
		t.Fatalf("Sign Out Others left %+v", left)
	}
	apitest.Request(t, f, "DELETE", "/api/sessions/"+sessions[0].ID, "", nil, 204).Body.Close()
	apitest.OpenPage(t, f)
	res := apitest.Request(t, f, "GET", "/api/sessions", "", nil, 200)
	var next []accounts.SessionDevice
	err := json.NewDecoder(res.Body).Decode(&next)
	res.Body.Close()
	if err != nil || len(next) != 1 || next[0].ID == sessions[0].ID {
		t.Fatal("revoked session stayed active")
	}
}
