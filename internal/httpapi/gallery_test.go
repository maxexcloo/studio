package httpapi_test

import (
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

func TestGalleryFiltersAndLineage(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	var ids []int64
	for index, kind := range []string{"image", "video", "image"} {
		record := items.Media{AccountID: 1, Kind: kind, MIME: kind + "/png", Prompt: "River with gum trees", Model: "fixture",
			SetID: apitest.NamedSet(t, f, 1, "generation"), Verdict: "neutral", CreatedAt: int64(index+1) * 1000}
		if index == 2 {
			record.SetID = apitest.NamedSet(t, f, 1, "another")
			record.Prompt = "City streets"
		}
		item, err := f.Files.Ingest(t.Context(), fmt.Sprint(index), media.Input{Record: record, Body: io.NopCloser(strings.NewReader("fixture media"))})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item.ID)
	}
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE media SET parent_id=? WHERE id=?; UPDATE media SET created_at=id*1000, duration=id*4", ids[0], ids[2])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	stream := apitest.Stream(t, f, "")
	itemPath := fmt.Sprintf("/api/media/%d", ids[0])
	item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "PATCH", itemPath, `{"title":"<Artwork>","notes":"Bottlebrush by the creek"}`, nil, 200))
	if item.Notes == "" {
		t.Fatal("metadata missing")
	}
	apitest.EventOf(t, stream, "media.updated")
	apitest.Request(t, f, "PUT", itemPath+"/verdict", `{"verdict":"star"}`, nil, 200).Body.Close()
	apitest.EventOf(t, stream, "media.verdict")
	apitest.Request(t, f, "PUT", itemPath+"/verdict", `{"verdict":"hide"}`, nil, 200).Body.Close()
	undo := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "DELETE", itemPath+"/verdict", "", nil, 200))
	if undo.Verdict != "star" {
		t.Fatalf("undo returned %q", undo.Verdict)
	}
	search := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?q=bottlebrush+River&verdict=star&kind=image&model=fixture&from=1000&until=2000&has-video=true", "", nil, 200))
	if len(search.Items) != 1 || search.Items[0].ID != ids[0] {
		t.Fatalf("wrong search result: %+v", search)
	}
	if typed := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?q=bottle+riv", "", nil, 200)); len(typed.Items) != 1 || typed.Items[0].ID != ids[0] {
		t.Fatalf("search misses the start of a word: %+v", typed)
	}
	lengths := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?min-duration=5&max-duration=10", "", nil, 200))
	if len(lengths.Items) != 1 || lengths.Items[0].ID != ids[1] {
		t.Fatalf("wrong duration result: %+v", lengths)
	}
	apitest.Request(t, f, "GET", "/api/media?min-duration=long", "", nil, 400).Body.Close()
	sets := apitest.ReadJSON[apitest.Pages[items.GallerySet]](t, apitest.Request(t, f, "GET", "/api/sets", "", nil, 200))
	if len(sets.Items) != 2 || sets.Items[1].Members != 2 || !sets.Items[1].HasVideo || sets.Items[0].Cover != ids[2] || sets.Items[1].Cover != ids[1] {
		t.Fatalf("wrong gallery sets: %+v", sets)
	}
	first := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media?set=%d&sort=oldest&limit=1", *apitest.NamedSet(t, f, 1, "generation")), "", nil, 200))
	if len(first.Items) != 1 || first.Items[0].ID != ids[0] || first.NextCursor == "" {
		t.Fatalf("wrong first set page: %+v", first)
	}
	next := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media?set=%d&sort=oldest&limit=1&cursor=%s", *apitest.NamedSet(t, f, 1, "generation"), first.NextCursor), "", nil, 200))
	if len(next.Items) != 1 || next.Items[0].ID != ids[1] || next.NextCursor != "" {
		t.Fatalf("wrong second set page: %+v", next)
	}
	versions := apitest.ReadJSON[[]items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/versions", ids[2]), "", nil, 200))
	if len(versions) != 2 || versions[0].ID != ids[0] || versions[1].ID != ids[2] {
		t.Fatal("wrong lineage")
	}
	mid := apitest.ReadJSON[listing.View](t, apitest.Request(t, f, "POST", "/api/gallery/views", `{"name":"Mid","filters":{"minDuration":5,"maxDuration":10}}`, nil, 201))
	if views := apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200)); len(views) != 1 || views[0].Count != 1 {
		t.Fatalf("view ignores duration: %+v", views)
	}
	apitest.Request(t, f, "DELETE", "/api/gallery/views/"+mid.ID, "", nil, 204).Body.Close()
	// The fixtures are decades old, so a view of the past week counts only what is made now.
	week := apitest.ReadJSON[listing.View](t, apitest.Request(t, f, "POST", "/api/gallery/views", `{"name":"Week","filters":{"days":7}}`, nil, 201))
	if week.Count != 0 {
		t.Fatalf("view ignores its days: %+v", week)
	}
	apitest.Request(t, f, "DELETE", "/api/gallery/views/"+week.ID, "", nil, 204).Body.Close()
	view := apitest.ReadJSON[listing.View](t, apitest.Request(t, f, "POST", "/api/gallery/views", `{"name":"Creek","filters":{"q":"Bottlebrush"}}`, nil, 201))
	apitest.Request(t, f, "PUT", "/api/gallery/views/"+view.ID, `{"name":"Streams","filters":{"kind":"video"}}`, nil, 200).Body.Close()
	views := apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200))
	if len(views) != 1 || views[0].Name != "Streams" {
		t.Fatal("view was not updated")
	}
	apitest.Request(t, f, "DELETE", "/api/gallery/views/"+view.ID, "", nil, 204).Body.Close()
}

func TestGroupGrantsAndAdminIsolation(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"data":[{"id":"allowed"},{"id":"hidden"}]}`)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	group := apitest.ReadJSON[accounts.Group](t, apitest.Request(t, f, "POST", "/api/admin/groups", `{"name":"Selected","models":["allowed"],"features":{"loras":false}}`, nil, 201))
	apitest.Request(t, f, "PUT", "/api/admin/default-group", fmt.Sprintf(`{"groupId":%q}`, group.ID), nil, 204).Body.Close()
	user, err := f.DB.Accounts.SignIn(t.Context(), "fixture user", "A User", false)
	if err != nil || user.GroupID == nil || *user.GroupID != group.ID || user.Access.Features["loras"] {
		t.Fatalf("wrong effective grant: %+v %v", user, err)
	}
	if !user.AllowsModel("allowed") || user.AllowsModel("hidden") {
		t.Fatal("wrong model grant")
	}
	if err := f.DB.Accounts.SaveGroup(t.Context(), user.ID, group); err != accounts.ErrForbidden {
		t.Fatalf("ordinary user edited group: %v", err)
	}
	apitest.Request(t, f, "DELETE", "/api/admin/groups/"+group.ID, "", nil, 409).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/admin/accounts/1", "", nil, 409).Body.Close()
	// Single-user mode keeps accounts it creates under local, where no one signs in as them.
	created := apitest.ReadJSON[accounts.AdminAccount](t, apitest.Request(t, f, "POST", "/api/admin/accounts", `{"name":"Second","role":"administrator","subject":"second"}`, nil, 201))
	if created.Subject != "local second" {
		t.Fatalf("single-user account identity: %+v", created)
	}
	apitest.Request(t, f, "POST", "/api/admin/accounts", `{"name":"Third","role":"user"}`, nil, 400).Body.Close()
	// Nor do they hold back the first OIDC administrator should the database later move to OIDC.
	if boss, err := f.DB.Accounts.SignIn(t.Context(), "https://issuer.example boss", "Boss", true); err != nil || boss.Role != accounts.Administrator {
		t.Fatalf("bootstrap administrator: %+v %v", boss, err)
	}
	apitest.Request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", user.ID), `{"role":"owner"}`, nil, 400).Body.Close()
	if edited := apitest.ReadJSON[accounts.AdminAccount](t, apitest.Request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", user.ID), `{"disabled":true}`, nil, 200)); edited.Name != "A User" || edited.Role != accounts.User || edited.GroupID == nil || *edited.GroupID != group.ID {
		t.Fatalf("a partial edit changed other fields: %+v", edited)
	}
	if _, err := f.DB.Accounts.SignIn(t.Context(), "fixture user", "A User", false); err != sql.ErrNoRows {
		t.Fatalf("disabled account signed in: %v", err)
	}
}
