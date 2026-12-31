package gallery_test

import (
	"database/sql"
	"fmt"
	"io"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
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
	// The Videos page lists videos and audio together.
	for kinds, want := range map[string]int{"video,audio": 1, "image,video": 3, "audio": 0} {
		if both := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?kind="+kinds, "", nil, 200)); len(both.Items) != want {
			t.Fatalf("%s lists %d items, want %d", kinds, len(both.Items), want)
		}
		if sets := apitest.ReadJSON[apitest.Pages[items.GallerySet]](t, apitest.Request(t, f, "GET", "/api/sets?kind="+kinds, "", nil, 200)); len(sets.Items) != min(want, 2) {
			t.Fatalf("%s lists %d sets, want %d", kinds, len(sets.Items), min(want, 2))
		}
	}
	apitest.Request(t, f, "GET", "/api/media?kind=video,sculpture", "", nil, 400).Body.Close()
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

func TestCollectionMembersChangeAtomically(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Params: "{}"}, {Kind: "image", Prompt: "Harbour", Params: "{}"}, {Kind: "image", Prompt: "Foreign", Params: "{}"}})
	other, err := f.DB.Accounts.Account(t.Context(), "second-owner", "Second owner")
	if err != nil {
		t.Fatal(err)
	}
	apitest.Exec(t, f, "UPDATE media SET account_id = ? WHERE id = ?", other.ID, items[2])
	apitest.Exec(t, f, "INSERT INTO gallery_collections VALUES (?, 'theirs', 'Theirs')", other.ID)
	c := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", "/api/gallery/collections", `{"name":"Coast"}`, nil, 200))
	path := "/api/gallery/collections/" + c.ID + "/media"
	members := func() []int64 { return apitest.IDs(t, f, "/api/media?collection="+c.ID) }
	// Two adds in sequence each keep the other's member, and repeating one is harmless.
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 200).Body.Close()
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[1]), nil, 200).Body.Close()
	if got := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d,%d]}`, items[0], items[1]), nil, 200)); got.Count != 2 || got.Name != "Coast" {
		t.Fatalf("adds lost or duplicated members: %+v", got)
	}
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[2]), nil, 404).Body.Close()
	apitest.Request(t, f, "POST", "/api/gallery/collections/theirs/media", fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 404).Body.Close()
	if got := members(); len(got) != 2 {
		t.Fatalf("foreign media joined the collection: %v", got)
	}
	holding := func(ids ...int64) []string {
		query := url.Values{}
		for _, id := range ids {
			query.Add("id", strconv.FormatInt(id, 10))
		}
		return apitest.ReadJSON[[]string](t, apitest.Request(t, f, "GET", "/api/gallery/collections/holding?"+query.Encode(), "", nil, 200))
	}
	if both, all := holding(items[0], items[1]), holding(items[0], items[1], items[2]); !slices.Equal(both, []string{c.ID}) || len(all) != 0 {
		t.Fatalf("collections holding two of three = %v, all three = %v", both, all)
	}
	apitest.Request(t, f, "GET", "/api/gallery/collections/holding?id=x", "", nil, 400).Body.Close()
	if got := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "DELETE", path, fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 200)); got.Count != 1 {
		t.Fatalf("remove left the member: %+v", got)
	}
	if got := members(); !slices.Equal(got, items[1:2]) {
		t.Fatalf("remove touched other members: %v", got)
	}
	apitest.Request(t, f, "DELETE", "/api/gallery/collections/theirs/media", fmt.Sprintf(`{"ids":[%d]}`, items[2]), nil, 404).Body.Close()
}

// A collection counts, by kind, what its pages list: not what is disliked, archived or deleted.
func TestCollectionCountsWhatEachPageLists(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	item := func(kind string) apitest.FixtureItem {
		return apitest.FixtureItem{Kind: kind, Prompt: "Coast", Params: "{}"}
	}
	items := apitest.AddItems(t, f, []apitest.FixtureItem{item("image"), item("video"), item("video"), item("image"), item("image")})
	c := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", "/api/gallery/collections",
		fmt.Sprintf(`{"name":"Coast","mediaIds":[%d,%d,%d,%d,%d]}`, items[0], items[1], items[2], items[3], items[4]), nil, 200))
	if c.Count != 5 || c.Kinds["image"] != 3 || c.Kinds["video"] != 2 {
		t.Fatalf("saved: %+v", c)
	}
	apitest.Exec(t, f, "UPDATE media SET verdict='hide' WHERE id=?", items[3])
	apitest.Exec(t, f, "UPDATE media SET review='archived' WHERE id=?", items[4])
	apitest.Request(t, f, "POST", "/api/gallery/collections", `{"name":"Empty"}`, nil, 200).Body.Close()
	listed := apitest.ReadJSON[[]listing.Collection](t, apitest.Request(t, f, "GET", "/api/gallery/collections", "", nil, 200))
	if len(listed) != 2 || listed[0].Count != 3 || listed[0].Kinds["image"] != 1 || listed[0].Kinds["video"] != 2 || listed[1].Count != 0 {
		t.Fatalf("listed: %+v", listed)
	}
	for kind, n := range listed[0].Kinds {
		if got := apitest.IDs(t, f, "/api/media?kind="+kind+"&collection="+c.ID); len(got) != n {
			t.Fatalf("%s counts %d but lists %v", kind, n, got)
		}
	}
}

func TestBulkMarkViewed(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	now := time.Now().UnixMilli()
	var oldID, midID, newID int64
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		for _, spec := range []struct {
			out *int64
			at  int64
		}{{&oldID, now - 3*86_400_000}, {&midID, now - 86_400_000}, {&newID, now}} {
			if err := tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,review,verdict)
				VALUES (1,'image','x.png',64,64,0,'image/png','p','m',?,'composer','pending','neutral') RETURNING id`, spec.at).Scan(spec.out); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	res := apitest.ReadJSON[[]struct {
		ID    int64
		Error string
	}](t, apitest.Request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"action":"viewed","query":"kind=image&review=pending&verdict=neutral&viewed=false&until=%d"}`, now-1000), nil, 200))
	if len(res) != 2 || res[0].Error != "" || res[1].Error != "" {
		t.Fatalf("bulk viewed failed: %+v", res)
	}
	oldItem := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", oldID), "", nil, 200))
	midItem := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", midID), "", nil, 200))
	newItem := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", newID), "", nil, 200))
	if oldItem.ViewedAt == nil || oldItem.Review != "reviewed" || midItem.ViewedAt == nil || midItem.Review != "reviewed" {
		t.Fatalf("older items were not marked viewed & reviewed: old=%+v mid=%+v", oldItem, midItem)
	}
	if newItem.ViewedAt != nil || newItem.Review != "pending" {
		t.Fatalf("newer item should remain unviewed & pending: %+v", newItem)
	}
	counts := apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	if counts.Review != 1 {
		t.Fatalf("expected 1 review item left, got %+v", counts)
	}
	empty := apitest.ReadJSON[[]struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"action":"viewed","query":"kind=image&review=pending&viewed=false&until=%d"}`, now-1000), nil, 200))
	if len(empty) != 0 {
		t.Fatalf("expected empty result when nothing older matches, got %+v", empty)
	}
	// Undo names the items in a query, whose length isn't limited as a list of IDs is.
	apitest.Request(t, f, "POST", "/api/media/bulk", fmt.Sprintf(`{"action":"unviewed","query":"id=%d&id=%d"}`, oldID, midID), nil, 200)
	oldItem = apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", oldID), "", nil, 200))
	if oldItem.ViewedAt != nil || oldItem.Review != "pending" {
		t.Fatalf("undone item should be unviewed & pending: %+v", oldItem)
	}
	counts = apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	if counts.Review != 3 {
		t.Fatalf("expected all 3 review items back, got %+v", counts)
	}
}
