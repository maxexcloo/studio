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

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAdminStorageUsageAndMaintenance(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.NotFoundHandler())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	other, err := f.DB.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	put := func(account int64, kind, body string) store.Media {
		t.Helper()
		item, err := f.Files.Ingest(t.Context(), "admin:"+body, media.Input{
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
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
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

	idle, err := f.DB.Account(t.Context(), "idle", "Idle")
	if err != nil {
		t.Fatal(err)
	}
	owners := apitest.ReadJSON[[]store.OwnerStats](t, apitest.Request(t, f, "GET", "/api/gallery/owners", "", nil, 200))
	thumb := int64(len("fixture thumb"))
	if len(owners) != 3 || owners[0].Items != 2 || owners[0].Images != 2 || owners[0].Bytes != int64(len("mine onemine two"))+2*thumb ||
		owners[0].Recent != (store.Recent{Images: 2, Videos: 1, CloudJobs: 1, GPUMilliseconds: 500}) || owners[1].Videos != 1 ||
		owners[2] != (store.OwnerStats{AccountID: idle.ID, Name: "Idle"}) {
		t.Fatalf("wrong owner statistics: %+v", owners)
	}
	// A gallery read is always the caller's own, whatever owner it names.
	if mine := apitest.IDs(t, f, fmt.Sprintf("/api/media?owner=%d", other.ID)); len(mine) != 2 {
		t.Fatalf("an administrator's gallery read listed another account's: %v", mine)
	}
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("UPDATE media SET bytes=NULL")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.Files.Measure(t.Context())
	if again := apitest.ReadJSON[[]store.OwnerStats](t, apitest.Request(t, f, "GET", "/api/gallery/owners", "", nil, 200)); again[0].Bytes != owners[0].Bytes || again[1].Bytes != owners[1].Bytes {
		t.Fatalf("measuring stored media disagreed with ingest: %+v %+v", again, owners)
	}

	events := apitest.Stream(t, f, "")
	if got := apitest.ReadJSON[struct{ Removed int64 }](t, apitest.Request(t, f, "DELETE", "/api/admin/accounts/1/gallery", "", nil, 200)); got.Removed != 2 {
		t.Fatalf("wrong deleted count: %+v", got)
	}
	if purged := apitest.EventOf(t, events, "gallery.purged"); !strings.Contains(string(purged.Data), `"ids":[`) {
		t.Fatalf("wrong purge event: %s", purged.Data)
	}
	owners = apitest.ReadJSON[[]store.OwnerStats](t, apitest.Request(t, f, "GET", "/api/gallery/owners", "", nil, 200))
	if len(owners) != 3 || owners[0].Items != 0 || owners[0].Bytes != 0 || owners[1].Items != 1 {
		t.Fatalf("Delete Gallery left items or took another account's: %+v", owners)
	}
	if _, err := f.DB.Media(t.Context(), other.ID, kept.ID); err != nil {
		t.Fatalf("another account's item went: %v", err)
	}
	apitest.Request(t, f, "DELETE", "/api/admin/accounts/999/gallery", "", nil, 404).Body.Close()

	type work struct {
		ImageModel, VideoModel, TextModel string
		VideoSeconds                      int
	}
	if got := apitest.ReadJSON[work](t, apitest.Request(t, f, "GET", "/api/settings/work", "", nil, 200)); got != (work{}) {
		t.Fatalf("wrong work defaults: %+v", got)
	}
	apitest.Request(t, f, "PUT", "/api/admin/work", `{"videoSeconds":61}`, nil, 400).Body.Close()
	saved := work{ImageModel: "image-model", VideoModel: "video-model", TextModel: "text-model", VideoSeconds: 8}
	body, _ := json.Marshal(map[string]any{"imageModel": saved.ImageModel, "videoModel": saved.VideoModel,
		"textModel": saved.TextModel, "videoSeconds": 8})
	apitest.Request(t, f, "PUT", "/api/admin/work", string(body), nil, 200).Body.Close()
	if got := apitest.ReadJSON[work](t, apitest.Request(t, f, "GET", "/api/settings/work", "", nil, 200)); got != saved {
		t.Fatalf("work defaults not saved: %+v", got)
	}
	for _, path := range []string{"/api/preferences", "/api/sessions", "/api/characters", "/api/gallery/collections", "/api/admin/accounts/1/work", "/api/admin/jobs"} {
		apitest.Request(t, f, "HEAD", path, "", nil, 200).Body.Close()
	}
	var published struct {
		Work    work
		Version int64
	}
	if err := json.Unmarshal(apitest.EventOf(t, events, "settings.work").Data, &published); err != nil || published.Work != saved || published.Version != 1 {
		t.Fatalf("settings.work did not carry the saved defaults: %+v %v", published, err)
	}

	for name, call := range map[string]func() error{
		"owners":  func() error { _, err := f.DB.OwnerStats(t.Context(), other.ID); return err },
		"delete":  func() error { _, err := f.DB.PurgeGalleryBatch(t.Context(), other.ID, 1, 10); return err },
		"failed":  func() error { _, err := f.DB.ClearFailed(t.Context(), other.ID, nil); return err },
		"setting": func() error { return f.DB.SaveSetting(t.Context(), other.ID, "work", saved, nil) },
	} {
		if err := call(); !errors.Is(err, store.ErrForbidden) {
			t.Fatalf("%s: an ordinary account was not refused: %v", name, err)
		}
	}

	// A removed account's gallery stays listed until Delete Gallery clears it.
	apitest.Exec(t, f, "UPDATE accounts SET deleted=1, disabled=1 WHERE id=?", other.ID)
	listed := func() []store.OwnerStats {
		return apitest.ReadJSON[[]store.OwnerStats](t, apitest.Request(t, f, "GET", "/api/gallery/owners", "", nil, 200))
	}
	if owners := listed(); !slices.ContainsFunc(owners, func(o store.OwnerStats) bool { return o.AccountID == other.ID && o.Removed && o.Items == 1 }) {
		t.Fatalf("a removed account's gallery is not listed: %+v", owners)
	}
	if got := apitest.ReadJSON[struct{ Removed int64 }](t, apitest.Request(t, f, "DELETE", fmt.Sprintf("/api/admin/accounts/%d/gallery", other.ID), "", nil, 200)); got.Removed != 1 {
		t.Fatalf("a removed account's gallery could not be deleted: %+v", got)
	}
	if owners := listed(); slices.ContainsFunc(owners, func(o store.OwnerStats) bool { return o.AccountID == other.ID }) {
		t.Fatalf("a removed account with nothing left is still listed: %+v", owners)
	}
}

// Groups decide LoRA access; a person turns off only uncensored models for themselves.
func TestPeopleTurnOffOnlyUncensoredModels(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	apitest.Request(t, f, "PUT", "/api/me/features", `{"loras":true}`, nil, 400).Body.Close()
	account := apitest.ReadJSON[store.Account](t, apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200))
	if !account.Access.Features["loras"] || account.Access.Features["uncensoredModels"] {
		t.Fatalf("features after turning off uncensored models: %v", account.Access.Features)
	}
	if !slices.Equal(account.Access.Off, []string{"uncensoredModels"}) {
		t.Fatalf("what the person turned off themselves: %v", account.Access.Off)
	}
	account = apitest.ReadJSON[store.Account](t, apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200))
	if !account.Access.Features["uncensoredModels"] || len(account.Access.Off) != 0 {
		t.Fatalf("access after turning uncensored models on again: %+v", account.Access)
	}
}

// An administrator sets another account's Settings › Models overrides and nothing else of theirs; an
// ordinary account can't set anyone's.
func TestAdministratorSetsAccountDefaults(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	other, err := f.DB.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/api/admin/accounts/%d/work", other.ID)
	apitest.Request(t, f, "PATCH", path, `{"imageModel":"mine","imageCount":4}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PATCH", path, fmt.Sprintf(`{"imageCount":%d}`, store.MaxImageCount+1), nil, 400).Body.Close()
	got := apitest.ReadJSON[store.WorkOverrides](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if got.ImageModel == nil || *got.ImageModel != "mine" || got.ImageCount == nil || *got.ImageCount != 4 {
		t.Fatalf("overrides: %+v", got)
	}
	if _, err := f.DB.PatchAccountWork(t.Context(), other.ID, other.ID, store.WorkOverrides{}); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("an ordinary account was not refused: %v", err)
	}
}

// An administrator's usage without an owner is every account's; anyone else's is only their own.
func TestUsageStatisticsEveryoneForAdministrators(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	other, err := f.DB.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at) VALUES
		(1,'image','radiance','mine','{}','done',?1,?1),(?2,'image','radiance','theirs','{}','done',?1,?1)`, now, other.ID)
	models := func(path string) []string {
		var out []string
		for _, row := range apitest.ReadJSON[[]store.UsageRecord](t, apitest.Request(t, f, "GET", path, "", nil, 200)) {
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
	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	if got := models("/api/usage-statistics"); !slices.Equal(got, []string{"mine"}) {
		t.Fatalf("an ordinary account read others' usage: %v", got)
	}
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/usage-statistics?owner=%d", other.ID), "", nil, 403).Body.Close()
}

// The uncensored default models are shown to, and set by, only accounts with Uncensored Models, and an
// administrator without them saves the rest around them.
func TestUncensoredDefaultsNeedUncensoredModels(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	other, err := f.DB.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	apitest.Exec(t, f, `UPDATE account_groups SET features='{}'`)
	path := fmt.Sprintf("/api/admin/accounts/%d/work", other.ID)
	send := func(method, path, body string, status int) string {
		t.Helper()
		res := apitest.Request(t, f, method, path, body, nil, status)
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	access := func(on bool) { send("PUT", "/api/me/features", fmt.Sprintf(`{"uncensoredModels":%t}`, on), 200) }

	send("PUT", "/api/admin/work", `{"imageModel":"usual","imageModelFastUncensored":"studio-open"}`, 200)
	send("PATCH", "/api/preferences", `{"textModelUncensored":"own-open"}`, 200)
	send("PATCH", path, `{"imageModelUncensored":"theirs-open"}`, 403)
	if got := send("GET", path, "", 200); !strings.Contains(got, `"uncensored":false`) {
		t.Errorf("an account without access may be set uncensored models: %s", got)
	}

	events := apitest.Stream(t, f, "")
	access(false)
	send("PUT", "/api/admin/work", `{"imageModelUncensored":"new-open"}`, 403)
	send("PATCH", "/api/preferences", `{"imageModelUncensored":"new-open"}`, 403)
	seen := send("PUT", "/api/admin/work", `{"imageModel":"changed"}`, 200) + send("GET", "/api/settings/work", "", 200) + send("GET", "/api/preferences", "", 200) +
		string(apitest.EventOf(t, events, "settings.work").Data)
	if strings.Contains(seen, "-open") {
		t.Errorf("an account without access sees %s", seen)
	}

	access(true)
	if got := send("GET", "/api/settings/work", "", 200); !strings.Contains(got, "studio-open") || !strings.Contains(got, "changed") {
		t.Errorf("saving around the uncensored defaults left %s", got)
	}
	if got := send("GET", "/api/preferences", "", 200); !strings.Contains(got, "own-open") {
		t.Errorf("the account's own uncensored model is gone: %s", got)
	}
	apitest.Exec(t, f, `UPDATE account_groups SET features='{"uncensoredModels":true}'`)
	if got := send("PATCH", path, `{"imageModelUncensored":"theirs-open"}`, 200); !strings.Contains(got, "theirs-open") || !strings.Contains(got, `"uncensored":true`) {
		t.Errorf("an account with access got %s", got)
	}
	access(false)
	if got := send("GET", path, "", 200); strings.Contains(got, "-open") {
		t.Errorf("an administrator without access sees another's %s", got)
	}
}
