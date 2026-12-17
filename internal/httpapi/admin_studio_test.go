package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAdminStorageUsageAndMaintenance(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.NotFoundHandler())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	other, err := f.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	put := func(account int64, kind, body string) store.Media {
		t.Helper()
		item, err := f.files.Ingest(t.Context(), "admin:"+body, media.Input{
			Record: store.Media{AccountID: account, Kind: kind, MIME: "image/png", Prompt: body, Model: "fixture"},
			Body:   io.NopCloser(strings.NewReader(body)),
		})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	put(1, "image", "mine one")
	put(1, "image", "mine two")
	kept := put(other.ID, "video", "theirs")
	now := time.Now().UnixMilli()
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at,started_at) VALUES
			(1,'image','radiance','fixture','{}','done',?1,?1+500,?1),
			(1,'video','cloud','fixture','{}','done',?1,?1,?1),
			(1,'image','radiance','fixture','{}','failed',?1,?1,NULL),
			(?2,'image','radiance','fixture','{}','cancelled',?1,?1,NULL),
			(?2,'image','radiance','fixture','{}','failed',?1,?1,NULL)`, now, other.ID)
		if err != nil {
			return err
		}
		_, err = tx.Exec("UPDATE media SET job_id = CASE WHEN id IN (1,2) THEN 1 ELSE 2 END WHERE id IN (1,2,3)")
		return err
	}); err != nil {
		t.Fatal(err)
	}

	idle, err := f.db.Account(t.Context(), "idle", "Idle")
	if err != nil {
		t.Fatal(err)
	}
	owners := readJSON[[]store.OwnerStats](t, request(t, f, "GET", "/api/gallery/owners", "", nil, 200))
	thumb := int64(len("fixture thumb"))
	if len(owners) != 3 || owners[0].Items != 2 || owners[0].Images != 2 || owners[0].Bytes != int64(len("mine onemine two"))+2*thumb ||
		owners[0].Recent != (store.Recent{Images: 2, Videos: 1, CloudJobs: 1, GPUMilliseconds: 500}) || owners[1].Videos != 1 ||
		owners[2] != (store.OwnerStats{AccountID: idle.ID, Name: "Idle"}) {
		t.Fatalf("wrong owner statistics: %+v", owners)
	}
	// A gallery read is always the caller's own, whatever owner it names.
	if mine := ids(t, f, fmt.Sprintf("/api/media?owner=%d", other.ID)); len(mine) != 2 {
		t.Fatalf("an administrator's gallery read listed another account's: %v", mine)
	}
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("UPDATE media SET bytes=NULL")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.files.Measure(t.Context())
	if again := readJSON[[]store.OwnerStats](t, request(t, f, "GET", "/api/gallery/owners", "", nil, 200)); again[0].Bytes != owners[0].Bytes || again[1].Bytes != owners[1].Bytes {
		t.Fatalf("measuring stored media disagreed with ingest: %+v %+v", again, owners)
	}

	type failed struct {
		Total  int64
		Owners []struct{ AccountID, Count int64 }
	}
	if got := readJSON[failed](t, request(t, f, "GET", "/api/admin/failed", "", nil, 200)); got.Total != 3 || len(got.Owners) != 2 {
		t.Fatalf("wrong failed counts: %+v", got)
	}
	if got := readJSON[failed](t, request(t, f, "DELETE", fmt.Sprintf("/api/admin/failed?owner=%d", other.ID), "", nil, 200)); got.Total != 1 || got.Owners[0].AccountID != 1 {
		t.Fatalf("clearing one account touched another: %+v", got)
	}
	if got := readJSON[failed](t, request(t, f, "DELETE", "/api/admin/failed", "", nil, 200)); got.Total != 0 {
		t.Fatalf("clearing every account left items: %+v", got)
	}

	events := stream(t, f, "")
	if got := readJSON[struct{ Removed int64 }](t, request(t, f, "DELETE", "/api/admin/accounts/1/gallery", "", nil, 200)); got.Removed != 2 {
		t.Fatalf("wrong deleted count: %+v", got)
	}
	if purged := eventOf(t, events, "gallery.purged"); !strings.Contains(string(purged.data), `"ids":[`) {
		t.Fatalf("wrong purge event: %s", purged.data)
	}
	owners = readJSON[[]store.OwnerStats](t, request(t, f, "GET", "/api/gallery/owners", "", nil, 200))
	if len(owners) != 3 || owners[0].Items != 0 || owners[0].Bytes != 0 || owners[1].Items != 1 {
		t.Fatalf("Delete Gallery left items or took another account's: %+v", owners)
	}
	if _, err := f.db.Media(t.Context(), other.ID, kept.ID); err != nil {
		t.Fatalf("another account's item went: %v", err)
	}
	request(t, f, "DELETE", "/api/admin/accounts/999/gallery", "", nil, 404).Body.Close()

	type work struct {
		ImageModel, VideoModel, EditModel, TextModel string
		DreamImageProvider, DreamVideoProvider       string
		VideoSeconds                                 int
	}
	if got := readJSON[work](t, request(t, f, "GET", "/api/settings/work", "", nil, 200)); got != (work{DreamImageProvider: "radiance", DreamVideoProvider: "radiance"}) {
		t.Fatalf("wrong work defaults: %+v", got)
	}
	request(t, f, "PUT", "/api/admin/work", `{"dreamImageProvider":"gpu","dreamVideoProvider":"radiance","videoSeconds":5}`, nil, 400).Body.Close()
	request(t, f, "PUT", "/api/admin/work", `{"dreamImageProvider":"radiance","dreamVideoProvider":"radiance","videoSeconds":61}`, nil, 400).Body.Close()
	saved := work{ImageModel: "image-model", VideoModel: "video-model", EditModel: "edit-model", TextModel: "text-model", DreamImageProvider: "radiance", DreamVideoProvider: "cloud", VideoSeconds: 8}
	body, _ := json.Marshal(map[string]any{"imageModel": saved.ImageModel, "videoModel": saved.VideoModel, "editModel": saved.EditModel,
		"textModel": saved.TextModel, "dreamImageProvider": "radiance", "dreamVideoProvider": "cloud", "videoSeconds": 8})
	request(t, f, "PUT", "/api/admin/work", string(body), nil, 200).Body.Close()
	if got := readJSON[work](t, request(t, f, "GET", "/api/settings/work", "", nil, 200)); got != saved {
		t.Fatalf("work defaults not saved: %+v", got)
	}
	var published struct {
		Work    work
		Version int64
	}
	if err := json.Unmarshal(eventOf(t, events, "settings.work").data, &published); err != nil || published.Work != saved || published.Version != 1 {
		t.Fatalf("settings.work did not carry the saved defaults: %+v %v", published, err)
	}

	for name, call := range map[string]func() error{
		"owners":  func() error { _, err := f.db.OwnerStats(t.Context(), other.ID); return err },
		"delete":  func() error { _, err := f.db.PurgeGalleryBatch(t.Context(), other.ID, 1, 10); return err },
		"failed":  func() error { _, err := f.db.ClearFailed(t.Context(), other.ID, nil); return err },
		"setting": func() error { return f.db.SaveSetting(t.Context(), other.ID, "work", saved, nil) },
	} {
		if err := call(); !errors.Is(err, store.ErrForbidden) {
			t.Fatalf("%s: an ordinary account was not refused: %v", name, err)
		}
	}

	// A removed account's gallery stays listed until Delete Gallery clears it.
	exec(t, f, "UPDATE accounts SET deleted=1, disabled=1 WHERE id=?", other.ID)
	listed := func() []store.OwnerStats {
		return readJSON[[]store.OwnerStats](t, request(t, f, "GET", "/api/gallery/owners", "", nil, 200))
	}
	if owners := listed(); !slices.ContainsFunc(owners, func(o store.OwnerStats) bool { return o.AccountID == other.ID && o.Removed && o.Items == 1 }) {
		t.Fatalf("a removed account's gallery is not listed: %+v", owners)
	}
	if got := readJSON[struct{ Removed int64 }](t, request(t, f, "DELETE", fmt.Sprintf("/api/admin/accounts/%d/gallery", other.ID), "", nil, 200)); got.Removed != 1 {
		t.Fatalf("a removed account's gallery could not be deleted: %+v", got)
	}
	if owners := listed(); slices.ContainsFunc(owners, func(o store.OwnerStats) bool { return o.AccountID == other.ID }) {
		t.Fatalf("a removed account with nothing left is still listed: %+v", owners)
	}
}

// Groups decide LoRA access; a person turns off only uncensored models for themselves.
func TestPeopleTurnOffOnlyUncensoredModels(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "")
	request(t, f, "PUT", "/api/me/features", `{"loras":true}`, nil, 400).Body.Close()
	account := readJSON[store.Account](t, request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200))
	if !account.Access.Features["loras"] || account.Access.Features["uncensoredModels"] {
		t.Fatalf("features after turning off uncensored models: %v", account.Access.Features)
	}
}

// An administrator sets another account's Defaults overrides and nothing else of theirs; an
// ordinary account can't set anyone's.
func TestAdministratorSetsAccountDefaults(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "")
	other, err := f.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/api/admin/accounts/%d/work", other.ID)
	request(t, f, "PATCH", path, `{"imageModel":"mine","imageCount":4}`, nil, 200).Body.Close()
	request(t, f, "PATCH", path, fmt.Sprintf(`{"imageCount":%d}`, store.MaxImageCount+1), nil, 400).Body.Close()
	got := readJSON[store.WorkOverrides](t, request(t, f, "GET", path, "", nil, 200))
	if got.ImageModel == nil || *got.ImageModel != "mine" || got.ImageCount == nil || *got.ImageCount != 4 {
		t.Fatalf("overrides: %+v", got)
	}
	if _, err := f.db.PatchAccountWork(t.Context(), other.ID, other.ID, store.WorkOverrides{}); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("an ordinary account was not refused: %v", err)
	}
}

// An administrator edits another account's Taste and Dream; the account starts with Dream paused.
func TestAdministratorSetsAccountTasteAndDream(t *testing.T) {
	t.Parallel()
	f := dreamFixture(t, "", 4)
	other, err := f.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	base := fmt.Sprintf("/api/plugins/taste/accounts/%d/profile", other.ID)
	request(t, f, "PATCH", base, `{"likes":{"text":"coastlines","refs":[]}}`, nil, 200).Body.Close()
	if got := readJSON[struct {
		Preferences struct{ Likes struct{ Text string } }
	}](t, request(t, f, "GET", base, "", nil, 200)); got.Preferences.Likes.Text != "coastlines" {
		t.Fatalf("taste: %+v", got)
	}
	dream := fmt.Sprintf("/api/plugins/dream/accounts/%d/", other.ID)
	if got := readJSON[struct{ Paused bool }](t, request(t, f, "GET", dream+"state", "", nil, 200)); !got.Paused {
		t.Fatal("a new account's Dream is not paused")
	}
	request(t, f, "POST", dream+"resume", "", nil, 200).Body.Close()
	if got := readJSON[struct{ Paused bool }](t, request(t, f, "GET", dream+"state", "", nil, 200)); got.Paused {
		t.Fatal("Dream did not resume")
	}
}

// An administrator's usage without an owner is every account's; anyone else's is only their own.
func TestUsageStatisticsEveryoneForAdministrators(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "")
	other, err := f.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	exec(t, f, `INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at) VALUES
		(1,'image','radiance','mine','{}','done',?1,?1),(?2,'image','radiance','theirs','{}','done',?1,?1)`, now, other.ID)
	models := func(path string) []string {
		var out []string
		for _, row := range readJSON[[]store.UsageRecord](t, request(t, f, "GET", path, "", nil, 200)) {
			out = append(out, row.Model)
		}
		slices.Sort(out)
		return out
	}
	if got := models("/api/usage-statistics"); !slices.Equal(got, []string{"mine", "theirs"}) {
		t.Fatalf("an administrator's Everyone left accounts out: %v", got)
	}
	if got := models(fmt.Sprintf("/api/usage-statistics?owner=%d", other.ID)); !slices.Equal(got, []string{"theirs"}) {
		t.Fatalf("one account's usage included another's: %v", got)
	}
	exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	if got := models("/api/usage-statistics"); !slices.Equal(got, []string{"mine"}) {
		t.Fatalf("an ordinary account read others' usage: %v", got)
	}
	request(t, f, "GET", fmt.Sprintf("/api/usage-statistics?owner=%d", other.ID), "", nil, 403).Body.Close()
}
