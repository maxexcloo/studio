package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

func TestGalleryFiltersLineageAndShares(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "")
	var ids []int64
	for index, kind := range []string{"image", "video", "image"} {
		record := store.Media{AccountID: 1, Kind: kind, MIME: kind + "/png", Prompt: "River with gum trees", Model: "fixture",
			SetID: namedSet(t, f, 1, "generation"), Verdict: "neutral", CreatedAt: int64(index+1) * 1000}
		if index == 2 {
			record.SetID = namedSet(t, f, 1, "another")
			record.Prompt = "City streets"
		}
		item, err := f.files.Ingest(t.Context(), fmt.Sprint(index), media.Input{Record: record, Body: io.NopCloser(strings.NewReader("fixture media"))})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item.ID)
	}
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE media SET parent_id=? WHERE id=?; UPDATE media SET created_at=id*1000, duration=id*4", ids[0], ids[2])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	stream := stream(t, f, "")
	itemPath := fmt.Sprintf("/api/media/%d", ids[0])
	item := readJSON[store.Media](t, request(t, f, "PATCH", itemPath, `{"title":"<Artwork>","notes":"Bottlebrush by the creek"}`, nil, 200))
	if item.Notes == "" {
		t.Fatal("metadata missing")
	}
	eventOf(t, stream, "media.updated")
	request(t, f, "PUT", itemPath+"/verdict", `{"verdict":"like"}`, nil, 200).Body.Close()
	eventOf(t, stream, "media.verdict")
	request(t, f, "PUT", itemPath+"/verdict", `{"verdict":"dislike"}`, nil, 200).Body.Close()
	undo := readJSON[store.Media](t, request(t, f, "DELETE", itemPath+"/verdict", "", nil, 200))
	if undo.Verdict != "like" {
		t.Fatalf("undo returned %q", undo.Verdict)
	}
	search := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?q=bottlebrush+River&verdict=like&kind=image&model=fixture&from=1000&until=2000&has-video=true", "", nil, 200))
	if len(search.Items) != 1 || search.Items[0].ID != ids[0] {
		t.Fatalf("wrong search result: %+v", search)
	}
	lengths := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?min-duration=5&max-duration=10", "", nil, 200))
	if len(lengths.Items) != 1 || lengths.Items[0].ID != ids[1] {
		t.Fatalf("wrong duration result: %+v", lengths)
	}
	request(t, f, "GET", "/api/media?min-duration=long", "", nil, 400).Body.Close()
	sets := readJSON[pages[store.GallerySet]](t, request(t, f, "GET", "/api/sets", "", nil, 200))
	if len(sets.Items) != 2 || sets.Items[1].Members != 2 || !sets.Items[1].HasVideo || sets.Items[0].Cover != ids[2] || sets.Items[1].Cover != ids[1] {
		t.Fatalf("wrong gallery sets: %+v", sets)
	}
	first := readJSON[pages[store.Media]](t, request(t, f, "GET", fmt.Sprintf("/api/media?set=%d&sort=oldest&limit=1", *namedSet(t, f, 1, "generation")), "", nil, 200))
	if len(first.Items) != 1 || first.Items[0].ID != ids[0] || first.NextCursor == "" {
		t.Fatalf("wrong first set page: %+v", first)
	}
	next := readJSON[pages[store.Media]](t, request(t, f, "GET", fmt.Sprintf("/api/media?set=%d&sort=oldest&limit=1&cursor=%s", *namedSet(t, f, 1, "generation"), first.NextCursor), "", nil, 200))
	if len(next.Items) != 1 || next.Items[0].ID != ids[1] || next.NextCursor != "" {
		t.Fatalf("wrong second set page: %+v", next)
	}
	versions := readJSON[[]store.Media](t, request(t, f, "GET", fmt.Sprintf("/api/media/%d/versions", ids[2]), "", nil, 200))
	if len(versions) != 2 || versions[0].ID != ids[0] || versions[1].ID != ids[2] {
		t.Fatal("wrong lineage")
	}
	mid := readJSON[store.View](t, request(t, f, "POST", "/api/gallery/views", `{"name":"Mid","filters":{"minDuration":5,"maxDuration":10}}`, nil, 201))
	if views := readJSON[[]store.View](t, request(t, f, "GET", "/api/gallery/views", "", nil, 200)); len(views) != 1 || views[0].Count != 1 {
		t.Fatalf("view ignores duration: %+v", views)
	}
	request(t, f, "DELETE", "/api/gallery/views/"+mid.ID, "", nil, 204).Body.Close()
	view := readJSON[store.View](t, request(t, f, "POST", "/api/gallery/views", `{"name":"Creek","filters":{"q":"Bottlebrush","trash":false}}`, nil, 201))
	request(t, f, "PUT", "/api/gallery/views/"+view.ID, `{"name":"Streams","filters":{"kind":"video"}}`, nil, 200).Body.Close()
	views := readJSON[[]store.View](t, request(t, f, "GET", "/api/gallery/views", "", nil, 200))
	if len(views) != 1 || views[0].Name != "Streams" {
		t.Fatal("view was not updated")
	}
	request(t, f, "DELETE", "/api/gallery/views/"+view.ID, "", nil, 204).Body.Close()
	link := readJSON[struct{ ID, URL string }](t, request(t, f, "POST", itemPath+"/shares", "", nil, 201))
	if err := f.db.CreateShare(t.Context(), 1, ids[0], store.Share{ID: "unsigned", CreatedAt: 1}, "unsigned-token"); err != nil {
		t.Fatal(err)
	}
	listed := readJSON[[]struct{ ID, URL string }](t, request(t, f, "GET", itemPath+"/shares", "", nil, 200))
	if len(listed) != 2 || listed[0] != link || !strings.HasPrefix(link.URL, "http://localhost/share/") || listed[1].URL != "" {
		t.Fatalf("share list does not repeat the signed link alone: %+v %+v", listed, link)
	}
	request(t, fixture{url: f.url, client: &http.Client{Timeout: f.client.Timeout}}, "GET", "/api/shares/unsigned-token", "", nil, 200).Body.Close()
	if others, err := f.db.Shares(t.Context(), 2, ids[0]); err != nil || len(others) != 0 {
		t.Fatalf("another account sees the shares: %+v %v", others, err)
	}
	public := fixture{url: f.url, client: &http.Client{Timeout: f.client.Timeout}}
	path := strings.TrimPrefix(link.URL, "http://localhost")
	response := request(t, public, "GET", path, "", nil, 200)
	page, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if !strings.Contains(string(page), "&lt;Artwork&gt;") || strings.Contains(string(page), "Bottlebrush") || response.Header.Get("Cache-Control") != "no-store" {
		t.Fatal("unexpected public page")
	}
	sharePath := strings.Replace(path, "/share/", "/api/shares/", 1)
	publicMedia := readJSON[map[string]json.RawMessage](t, request(t, public, "GET", sharePath, "", nil, 200))
	if publicMedia["notes"] != nil || publicMedia["params"] != nil || publicMedia["file"] == nil || publicMedia["fileName"] == nil || publicMedia["createdAt"] == nil {
		t.Fatal("unexpected public metadata")
	}
	request(t, public, "GET", sharePath+"/file", "", map[string]string{"Range": "bytes=0-6"}, 206).Body.Close()
	request(t, f, "DELETE", itemPath+"/shares/"+link.ID, "", nil, 204).Body.Close()
	request(t, public, "GET", sharePath+"/file", "", nil, 404).Body.Close()
}

func TestGroupGrantsAndAdminIsolation(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"data":[{"id":"allowed"},{"id":"hidden"}]}`)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	group := readJSON[store.Group](t, request(t, f, "POST", "/api/admin/groups", `{"name":"Selected","models":["allowed"],"features":{"loras":false}}`, nil, 201))
	request(t, f, "PUT", "/api/admin/default-group", fmt.Sprintf(`{"groupId":%q}`, group.ID), nil, 204).Body.Close()
	user, err := f.db.SignIn(t.Context(), "fixture user", "A User", false)
	if err != nil || user.GroupID == nil || *user.GroupID != group.ID || user.Access.Features["loras"] {
		t.Fatalf("wrong effective grant: %+v %v", user, err)
	}
	if !user.AllowsModel("allowed") || user.AllowsModel("hidden") {
		t.Fatal("wrong model grant")
	}
	if err := f.db.SaveGroup(t.Context(), user.ID, group); err != store.ErrForbidden {
		t.Fatalf("ordinary user edited group: %v", err)
	}
	request(t, f, "PUT", "/api/admin/model-policy", `{"model":"allowed","uncensored":true}`, nil, 204).Body.Close()
	restricted, err := f.db.RestrictedModel(t.Context(), "allowed")
	if err != nil || !restricted {
		t.Fatalf("model policy not saved: %v", err)
	}
	request(t, f, "DELETE", "/api/admin/groups/"+group.ID, "", nil, 409).Body.Close()
	request(t, f, "DELETE", "/api/admin/accounts/1", "", nil, 409).Body.Close()
	// Single-user mode keeps accounts it creates under local, where no one signs in as them.
	created := readJSON[store.AdminAccount](t, request(t, f, "POST", "/api/admin/accounts", `{"name":"Second","role":"administrator","subject":"second"}`, nil, 201))
	if created.Subject != "local second" {
		t.Fatalf("single-user account identity: %+v", created)
	}
	request(t, f, "POST", "/api/admin/accounts", `{"name":"Third","role":"user"}`, nil, 400).Body.Close()
	// Nor do they hold back the first OIDC administrator should the database later move to OIDC.
	if boss, err := f.db.SignIn(t.Context(), "https://issuer.example boss", "Boss", true); err != nil || boss.Role != store.Administrator {
		t.Fatalf("bootstrap administrator: %+v %v", boss, err)
	}
	request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", user.ID), `{"role":"owner"}`, nil, 400).Body.Close()
	if edited := readJSON[store.AdminAccount](t, request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", user.ID), `{"disabled":true}`, nil, 200)); edited.Name != "A User" || edited.Role != store.User || edited.GroupID == nil || *edited.GroupID != group.ID {
		t.Fatalf("a partial edit changed other fields: %+v", edited)
	}
	if _, err := f.db.SignIn(t.Context(), "fixture user", "A User", false); err != sql.ErrNoRows {
		t.Fatalf("disabled account signed in: %v", err)
	}
}
