package gallery_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

func TestGalleryListsBestMatchesFirst(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "A rainy street at night", Params: `{}`, Created: 1000},
		{Kind: "image", Prompt: "Night rain on an empty street", Params: `{}`, Created: 2000},
		{Kind: "image", Prompt: "A street at night", Params: `{}`, Created: 3000},
		{Kind: "image", Prompt: "Night sky", Params: `{}`, Created: 4000},
	})
	type page struct {
		Items      []items.Media
		NextCursor string
		Ranked     bool
		Close      []int64
	}
	list := func(query string) (page, []int64) {
		t.Helper()
		got := apitest.ReadJSON[page](t, apitest.Request(t, f, "GET", "/api/media?"+query, "", nil, 200))
		var ids []int64
		for _, item := range got.Items {
			ids = append(ids, item.ID)
		}
		return got, ids
	}
	first, ids := list("q=a+rainy+street+at+night&limit=2")
	if !first.Ranked || len(first.Close) != 0 || !slices.Equal(ids, listed[:2]) || first.NextCursor != "2" {
		t.Fatalf("best matches: %+v", first)
	}
	last, ids := list("q=a+rainy+street+at+night&limit=2&cursor=" + first.NextCursor)
	if !last.Ranked || !slices.Equal(last.Close, listed[2:3]) || !slices.Equal(ids, listed[2:3]) || last.NextCursor != "" {
		t.Fatalf("close matches: %+v", last)
	}
	// One word has nothing to rank, so its list stays in the sort's order.
	if one, ids := list("q=night"); one.Ranked || one.Close != nil || !slices.Equal(ids, []int64{listed[3], listed[2], listed[1], listed[0]}) {
		t.Fatalf("one word: %+v", one)
	}
}

func TestGalleryFindsByEveryFilterAndSort(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	day := int64(24 * time.Hour / time.Millisecond)
	start := time.Date(2026, 1, 31, 23, 30, 0, 0, time.UTC).UnixMilli()
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "Gum trees at dusk", Set: "set-a", Params: `{"loras":[{"name":"film-grain","strength":0.8},{"name":"off","enabled":false}]}`, Width: 1024, Height: 1024, Created: start},
		{Kind: "image", Prompt: "Harbour lights", Set: "set-a", Params: `{"loras":{"watercolour":0.6,"muted":0}}`, Width: 1536, Height: 864, Created: start + day},
		{Kind: "video", Prompt: "Surf at Bondi", Set: "set-b", Params: `{"lora":"film-grain:0.5"}`, Width: 720, Height: 1280, Created: start + 2*day},
		{Kind: "image", Prompt: "Red desert", Params: `{}`, Width: 4096, Height: 2304, Created: start + 40*day},
		{Kind: "image", Prompt: "Undated scan", Params: `{}`},
	})
	apitest.Exec(t, f, "UPDATE media SET origin = 'dream' WHERE id = ?", listed[1])
	apitest.Exec(t, f, "UPDATE media SET origin = 'chat', origin_ref = 'c1', parent_id = ? WHERE id = ?", listed[0], listed[2])
	apitest.Exec(t, f, `UPDATE media SET tags = '["coast","night"]', caption = 'Lights over a calm harbour' WHERE id = ?`, listed[1])
	apitest.Exec(t, f, "UPDATE media SET verdict = 'star' WHERE id IN (?, ?)", listed[2], listed[3])

	for path, want := range map[string][]int64{
		"lora=film-grain":             {listed[2], listed[0]},
		"lora=watercolour&lora=off":   {listed[1]},
		"lora=muted":                  {},
		"tag=coast":                   {listed[1]},
		"q=calm":                      {listed[1]},
		"size=up-to-1k":               {listed[0]},
		"size=1k-1.5k&size=over-2k":   {listed[3], listed[2], listed[1]},
		"aspect=portrait":             {listed[2]},
		"aspect=square":               {listed[0]},
		"aspect=landscape&kind=image": {listed[3], listed[1]},
		"origin=dream&origin=chat":    {listed[2], listed[1]},
		"origin=composer":             {listed[3], listed[0], listed[4]},
		"origin=chat&origin-ref=c1":   {listed[2]},
		"origin-ref=c2":               {},
		fmt.Sprintf("originals=true&set=%d", *apitest.NamedSet(t, f, 1, "set-b")): {},
		"sort=starred":                     {listed[3], listed[2], listed[1], listed[0], listed[4]},
		"sort=starred&limit=2&cursor=2":    {listed[1], listed[0]},
		"sort=oldest&verdict=star":         {listed[2], listed[3]},
		"from=2026-02-01&until=2026-02-03": {listed[2], listed[1]},
	} {
		if got := apitest.IDs(t, f, "/api/media?"+path); !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", path, got, want)
		}
	}
	apitest.Request(t, f, "GET", "/api/media?comparison=compared", "", nil, 400).Body.Close()
	apitest.Request(t, f, "GET", "/api/media?size=huge", "", nil, 400).Body.Close()

	// Seeded orders are stable across pages and differ between seeds.
	first := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?sort=shuffle&seed=a&limit=3", "", nil, 200))
	rest := apitest.IDs(t, f, "/api/media?sort=shuffle&seed=a&limit=3&cursor="+first.NextCursor)
	all := append([]int64{}, rest...)
	for _, item := range first.Items {
		all = append(all, item.ID)
	}
	slices.Sort(all)
	if first.NextCursor != "3" || len(rest) != 2 || !slices.Equal(all, listed) {
		t.Fatalf("shuffle pages: %+v then %v", first, rest)
	}
	apitest.Request(t, f, "GET", "/api/media?sort=shuffle", "", nil, 400).Body.Close()
	orders := map[string]bool{}
	for _, seed := range []string{"a", "b", "c", "d"} {
		orders[fmt.Sprint(apitest.IDs(t, f, "/api/media?sort=shuffle&seed="+seed))] = true
	}
	if len(orders) < 3 {
		t.Fatalf("seeds barely reshuffle: %v", orders)
	}
	shuffled := apitest.IDs(t, f, "/api/media?sort=shuffle&seed=a")
	if len(shuffled) != 5 || shuffled[4] != listed[0] && shuffled[4] != listed[1] {
		t.Fatalf("shuffle should lead with one of each set: %v", shuffled)
	}

	// An item that leaves the gallery leaves the order, so the pages before the last stay full.
	apitest.Exec(t, f, "UPDATE media SET hidden = 1 WHERE id = ?", first.Items[0].ID)
	again := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?sort=shuffle&seed=a&limit=3", "", nil, 200))
	if len(again.Items) != 3 || again.NextCursor != "3" || len(apitest.IDs(t, f, "/api/media?sort=shuffle&seed=a&limit=3&cursor=3")) != 1 {
		t.Fatalf("shuffle pages after an item left: %+v", again)
	}
	apitest.Exec(t, f, "UPDATE media SET hidden = 0 WHERE id = ?", first.Items[0].ID)
	sets := apitest.ReadJSON[apitest.Pages[items.GallerySet]](t, apitest.Request(t, f, "GET", "/api/sets?sort=most", "", nil, 200))
	if len(sets.Items) != 2 || sets.Items[0].ID != *apitest.NamedSet(t, f, 1, "set-a") || sets.Items[0].Members != 2 || sets.Items[0].Name != "Gum Trees at Dusk" ||
		sets.Items[1].Origin != "chat" || sets.Items[1].OriginRef != "c1" {
		t.Fatalf("sets by size: %+v", sets)
	}
	byName := apitest.ReadJSON[apitest.Pages[items.GallerySet]](t, apitest.Request(t, f, "GET", "/api/sets?sort=nameReverse&kind=video", "", nil, 200))
	if len(byName.Items) != 1 || byName.Items[0].ID != *apitest.NamedSet(t, f, 1, "set-b") {
		t.Fatalf("filtered sets: %+v", byName)
	}

	months := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?period=month&timeZone=Australia/Sydney", "", nil, 200))
	if want := []listing.GalleryPeriod{{Period: "2026-03", Items: 1}, {Period: "2026-02", Items: 3}, {Period: "undated", Items: 1}}; !slices.Equal(months, want) {
		t.Fatalf("months in Sydney: %+v", months)
	}
	utc := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?period=day&sort=oldest&kind=image", "", nil, 200))
	if utc[0] != (listing.GalleryPeriod{Period: "2026-01-31", Items: 1}) || utc[len(utc)-1].Period != "undated" {
		t.Fatalf("days in UTC: %+v", utc)
	}
	apitest.Exec(t, f, "UPDATE media SET viewed_at = 1 WHERE id = ?", listed[0])
	counts := apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	if review := apitest.IDs(t, f, "/api/media?kind=image&review=pending&verdict=neutral&viewed=false"); counts.Review != len(review) || counts.Review != 2 {
		t.Fatalf("the Review badge should count what Review opens on: %d, %v", counts.Review, review)
	}
	if timeline := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?kind=image", "", nil, 200)); counts.All != sumItems(timeline) {
		t.Fatalf("image page counts disagree with the timeline: %+v", counts)
	}
	apitest.Request(t, f, "GET", "/api/gallery/counts", "", nil, 400).Body.Close()
	apitest.Request(t, f, "GET", "/api/gallery/timeline?sort=starred", "", nil, 400).Body.Close()
	apitest.Request(t, f, "GET", "/api/gallery/timeline?timeZone=Nowhere/Else", "", nil, 400).Body.Close()

	facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
	if !slices.Equal(facets.LoRAs, []listing.FacetValue{{Value: "film-grain", Count: 2, Label: "film-grain"}, {Value: "watercolour", Count: 1, Label: "watercolour"}}) ||
		!slices.Equal(facets.Tags, []listing.FacetValue{{Value: "coast", Count: 1}, {Value: "night", Count: 1}}) ||
		!slices.Equal(facets.Sizes, []listing.FacetValue{{Value: "up-to-1k", Count: 1, Label: "Up to 1K"}, {Value: "1k-1.5k", Count: 2, Label: "1K–1.5K"}, {Value: "over-2k", Count: 1, Label: "Over 2K"}}) ||
		!slices.Equal(facets.Aspects, []listing.FacetValue{{Value: "landscape", Count: 2, Label: "Landscape"}, {Value: "portrait", Count: 1, Label: "Portrait"}, {Value: "square", Count: 1, Label: "Square"}}) ||
		!slices.Equal(facets.Origins, []listing.FacetValue{{Value: "chat", Count: 1}, {Value: "composer", Count: 3}, {Value: "dream", Count: 1}}) {
		t.Fatalf("facets: %+v", facets)
	}
	// A chosen LoRA leaves the other one to pick beside it, while the other facets narrow to it.
	chosen := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters?lora=watercolour", "", nil, 200))
	if len(chosen.LoRAs) != 2 || len(chosen.Sizes)+len(chosen.Aspects) >= len(facets.Sizes)+len(facets.Aspects) {
		t.Fatalf("facets with a LoRA chosen: %+v", chosen)
	}

	view := apitest.ReadJSON[listing.View](t, apitest.Request(t, f, "POST", "/api/gallery/views",
		`{"name":"Grain","filters":{"loras":["film-grain"],"sort":"starred"}}`, nil, 201))
	views := apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200))
	if view.Count != 2 || len(views) != 1 || views[0].Count != 2 {
		t.Fatalf("view counts: %+v %+v", view, views)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/media/", listed[0]), "", nil, 204).Body.Close()
	if views = apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200)); views[0].Count != 1 {
		t.Fatalf("view count kept a deleted item: %+v", views)
	}
	facets = apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
	if counted := facets.Origins[0].Count + facets.Origins[1].Count + facets.Origins[2].Count; counted != 4 {
		t.Fatalf("facets kept from before a change: %+v", facets.Origins)
	}
	apitest.Exec(t, f, `UPDATE media SET tags = (WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<250)
		SELECT json_group_array('tag-' || i) FROM n) WHERE id = ?`, listed[1])
	// A gallery of many tags lists the most used, the chosen beside them, and finds the rest by name.
	if facets = apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200)); len(facets.Tags) != listing.TagLimit || !facets.MoreTags {
		t.Fatalf("listed %d tags of 250: more %v", len(facets.Tags), facets.MoreTags)
	}
	last := listing.FacetValue{Value: "tag-99", Count: 1}
	if facets = apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters?tag=tag-99", "", nil, 200)); len(facets.Tags) != listing.TagLimit+1 || facets.Tags[listing.TagLimit] != last {
		t.Fatalf("a chosen tag outside the most used: %d tags, last %+v", len(facets.Tags), facets.Tags[len(facets.Tags)-1])
	}
	if found := apitest.ReadJSON[[]listing.FacetValue](t, apitest.Request(t, f, "GET", "/api/gallery/tags?search=AG-24", "", nil, 200)); len(found) != 11 || found[0].Value != "tag-24" {
		t.Fatalf("searched tags: %+v", found)
	}
}

func TestGalleryHidesHiddenItems(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Set: "walk", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "Creek", Set: "walk", Params: "{}", Width: 64, Height: 64, Created: 2000}})
	apitest.Exec(t, f, "UPDATE media SET verdict = 'hide' WHERE id = ?", items[0])
	if got := apitest.IDs(t, f, "/api/media"); !slices.Equal(got, items[1:]) {
		t.Fatalf("hidden listed: %v", got)
	}
	if got := apitest.IDs(t, f, "/api/media?verdict=hide"); !slices.Equal(got, items[:1]) {
		t.Fatalf("the Hidden filter missed its item: %v", got)
	}
	if all := apitest.ReadJSON[struct{ IDs []int64 }](t, apitest.Request(t, f, "GET", "/api/media?ids=true", "", nil, 200)); !slices.Equal(all.IDs, items[1:]) {
		t.Fatalf("ids=true listed %v", all.IDs)
	}
	days := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?period=day", "", nil, 200))
	facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
	if len(days) != 1 || days[0].Items != 1 || len(facets.Models) != 1 || facets.Models[0].Count != 1 {
		t.Fatalf("hidden counted: %+v %+v", days, facets)
	}
	apitest.Request(t, f, "POST", "/api/gallery/views", `{"name":"Kept","filters":{}}`, nil, 201).Body.Close()
	if views := apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200)); len(views) != 1 || views[0].Count != 1 {
		t.Fatalf("saved view counted hidden: %+v", views)
	}
}

func TestGalleryListsChosenItemsInOrder(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Set: "walk", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "Creek", Set: "walk", Params: "{}", Width: 64, Height: 64, Created: 2000}, {Kind: "video", Prompt: "Ridge", Params: "{}", Width: 64, Height: 64, Created: 3000}, {Kind: "image", Prompt: "Foreign", Params: "{}", Width: 64, Height: 64, Created: 4000}})
	other, err := f.DB.Accounts.Account(t.Context(), "second-owner", "Second owner")
	if err != nil {
		t.Fatal(err)
	}
	apitest.Exec(t, f, "UPDATE media SET hidden = 1 WHERE id IN (?, ?)", items[0], items[3])
	apitest.Exec(t, f, "UPDATE media SET origin = 'upload' WHERE id = ?", items[1])
	apitest.Exec(t, f, "UPDATE media SET account_id = ? WHERE id = ?", other.ID, items[3])
	// A disliked or archived result still shows where it was made, such as in its chat.
	apitest.Exec(t, f, "UPDATE media SET verdict = 'hide', origin = 'chat', origin_ref = 'talk' WHERE id = ?", items[2])
	apitest.Exec(t, f, "UPDATE media SET review = 'archived' WHERE id = ?", items[0])
	path := fmt.Sprintf("/api/media?id=%d&id=%d&id=%d&id=%d&id=%d", items[2], items[0], items[3], items[1], 999)
	if got := apitest.IDs(t, f, path); !slices.Equal(got, []int64{items[2], items[0], items[1]}) {
		t.Fatalf("chosen items: %v", got)
	}
	if got := apitest.IDs(t, f, path+"&kind=image"); !slices.Equal(got, []int64{items[0], items[1]}) {
		t.Fatalf("chosen images: %v", got)
	}
	if got := apitest.IDs(t, f, "/api/media?origin-ref=talk"); len(got) != 0 {
		t.Fatalf("the gallery lists a disliked item: %v", got)
	}
	if got := apitest.IDs(t, f, "/api/media?origin-ref=talk&verdict=any"); !slices.Equal(got, []int64{items[2]}) {
		t.Fatalf("any verdict: %v", got)
	}
	apitest.Exec(t, f, "UPDATE media SET review = 'archived' WHERE id = ?", items[2])
	if got := apitest.IDs(t, f, "/api/media?origin-ref=talk&verdict=any"); len(got) != 0 {
		t.Fatalf("an archived item listed without asking: %v", got)
	}
	if got := apitest.IDs(t, f, "/api/media?origin-ref=talk&verdict=any&review=any"); !slices.Equal(got, []int64{items[2]}) {
		t.Fatalf("any review: %v", got)
	}
	apitest.Exec(t, f, "UPDATE media SET deleted_at = 1 WHERE id = ?", items[2])
	if got := apitest.IDs(t, f, "/api/media?origin-ref=talk&verdict=any&review=any"); len(got) != 0 {
		t.Fatalf("a deleted item listed: %v", got)
	}
	apitest.Request(t, f, "GET", "/api/media?id=x", "", nil, 400).Body.Close()
}

func TestSetTitles(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Set: "walk", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "Creek", Set: "walk", Params: "{}", Width: 64, Height: 64, Created: 2000}})
	walk := fmt.Sprint("/api/sets/", *apitest.NamedSet(t, f, 1, "walk"))
	events := apitest.Stream(t, f, "")
	set := apitest.ReadJSON[items.GallerySet](t, apitest.Request(t, f, "PUT", walk, `{"title":" Morning Walk "}`, nil, 200))
	if set.Title != "Morning Walk" || set.Name != "Morning Walk" || set.Members != 2 {
		t.Fatalf("set title: %+v", set)
	}
	apitest.EventOf(t, events, "set.updated")
	sets := apitest.ReadJSON[apitest.Pages[items.GallerySet]](t, apitest.Request(t, f, "GET", "/api/sets", "", nil, 200))
	item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", listed[1]), "", nil, 200))
	if len(sets.Items) != 1 || sets.Items[0].Title != "Morning Walk" || item.SetTitle != "Morning Walk" {
		t.Fatalf("set title not returned: %+v %+v", sets, item)
	}
	apitest.Request(t, f, "PUT", "/api/sets/999999", `{"title":"Lost"}`, nil, 404).Body.Close()
	apitest.Request(t, f, "PUT", walk, `{"title":"`+strings.Repeat("a", items.MaxTitle+1)+`"}`, nil, 400).Body.Close()
	if set = apitest.ReadJSON[items.GallerySet](t, apitest.Request(t, f, "PUT", walk, `{"title":""}`, nil, 200)); set.Title != "" || set.Name != "Gum Trees" {
		t.Fatalf("cleared set title: %+v", set)
	}
	apitest.Request(t, f, "PUT", walk, `{"title":"Morning Walk"}`, nil, 200).Body.Close()
	if set = apitest.ReadJSON[items.GallerySet](t, apitest.Request(t, f, "PUT", walk, `{"pinned":true}`, nil, 200)); !set.Pinned || set.Title != "Morning Walk" {
		t.Fatalf("pinned set: %+v", set)
	}
	if set = apitest.ReadJSON[items.GallerySet](t, apitest.Request(t, f, "PUT", walk, `{"title":"Evening Walk"}`, nil, 200)); !set.Pinned || set.Title != "Evening Walk" {
		t.Fatalf("renamed pinned set: %+v", set)
	}
	if set = apitest.ReadJSON[items.GallerySet](t, apitest.Request(t, f, "PUT", walk, `{"pinned":false}`, nil, 200)); set.Pinned || set.Title != "Evening Walk" {
		t.Fatalf("unpinned set: %+v", set)
	}
}

func TestGalleryFiltersComparedItems(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"compare": compare.Plugin{}}, map[string]config.Plugin{"compare": {Enabled: true}})
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Variant", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "Alone", Params: "{}", Width: 64, Height: 64, Created: 2000},
		{Kind: "image", Prompt: "Another", Params: `{"seed":4}`, Width: 64, Height: 64, Created: 3000}, {Kind: "video", Prompt: "Clip", Params: "{}", Width: 64, Height: 64, Created: 4000}})
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'image','fixture','{}','done',0,0)`)
	apitest.Exec(t, f, "UPDATE media SET job_id = (SELECT max(id) FROM jobs) WHERE id = ?", listed[0])
	apitest.Exec(t, f, "INSERT INTO comparisons(account_id,title,prompt,created_at) VALUES (1,'','Variant',0)")
	apitest.Exec(t, f, "INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,job_id) VALUES (1,0,'A','image','fixture','{}',(SELECT max(id) FROM jobs))")
	if got := apitest.IDs(t, f, "/api/media?comparison=compared"); !slices.Equal(got, listed[:1]) {
		t.Fatalf("compared: %v", got)
	}
	if got := apitest.IDs(t, f, "/api/media?comparison=standalone"); !slices.Equal(got, []int64{listed[3], listed[2], listed[1]}) {
		t.Fatalf("standalone: %v", got)
	}
	page := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media", "", nil, 200))
	if len(page.Items) != 4 || page.Items[2].ComparisonID != nil || page.Items[3].ComparisonID == nil {
		t.Fatalf("compared flags: %+v", page.Items)
	}

	// Existing images compare without generating.
	more := listed[2:]
	url := "/api/plugins/compare/comparisons"
	for body, status := range map[string]int{
		fmt.Sprintf(`{"mediaIds":[%d]}`, listed[1]):                       400,
		fmt.Sprintf(`{"mediaIds":[%d,%d]}`, listed[1], listed[1]):         400,
		fmt.Sprintf(`{"mediaIds":[%d,%d]}`, listed[1], more[1]):           400,
		fmt.Sprintf(`{"mediaIds":[%d,999999]}`, listed[1]):                404,
		fmt.Sprintf(`{"mediaIds":[%d,%d],"vary":{}}`, listed[1], more[0]): 400,
	} {
		apitest.Request(t, f, "POST", url, body, nil, status).Body.Close()
	}
	created := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", url, fmt.Sprintf(`{"mediaIds":[%d,%d]}`, listed[1], more[0]), nil, 202))
	path := fmt.Sprint(url, "/", created.ID)
	again := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", url, fmt.Sprintf(`{"mediaIds":[%d,%d]}`, listed[1], more[0]), nil, 202))
	if again.ID != created.ID {
		t.Fatalf("the same images compared again made comparison %d, not %d", again.ID, created.ID)
	}
	type variant struct {
		Status string
		Media  []struct{ ID int64 }
	}
	got := apitest.ReadJSON[struct {
		Title, Prompt, Status string
		Variants              []variant
	}](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if got.Title != "Comparison" || got.Prompt != "Alone" || got.Status != "ready" || len(got.Variants) != 2 ||
		!slices.Equal(mediaIDs(got.Variants[1].Media), more[:1]) || got.Variants[0].Status != "done" {
		t.Fatalf("comparison from media: %+v", got)
	}
	template := apitest.ReadJSON[struct {
		Variants []struct{ Settings map[string]json.RawMessage }
	}](t, apitest.Request(t, f, "GET", path+"/recreate", "", nil, 200))
	if string(template.Variants[1].Settings["seed"]) != "4" || string(template.Variants[1].Settings["prompt"]) != `"Another"` {
		t.Fatalf("media variant template: %+v", template)
	}
	if got := apitest.IDs(t, f, "/api/media?comparison=standalone"); !slices.Equal(got, listed[3:]) {
		t.Fatalf("standalone after comparing media: %v", got)
	}
	// The View menu counts the comparisons and the tiles Runs and Chats list, and Filters the compared items.
	counts := apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	runs := apitest.IDs(t, f, "/api/media?kind=image&folded=1")
	chats := apitest.IDs(t, f, "/api/media?kind=image&chats=1")
	// Comparisons lists each comparison by its newest item, which carries the comparison and its count.
	tiles := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?kind=image&comparisons=1", "", nil, 200)).Items
	if counts.Compared != len(apitest.IDs(t, f, "/api/media?kind=image&comparison=compared")) || counts.Compared != 3 ||
		counts.Runs != len(runs) || counts.Chats != len(chats) || counts.Comparisons != 2 || len(tiles) != 2 ||
		tiles[0].ID != more[0] || tiles[0].Stack != 2 || *tiles[0].ComparisonID != created.ID || tiles[1].ID != listed[0] || tiles[1].Stack != 1 {
		t.Fatalf("counts: %+v, %d run tiles, %d chat tiles, comparison tiles %+v", counts, len(runs), len(chats), tiles)
	}
	// A tile deals out exactly what it counts.
	if got := apitest.IDs(t, f, fmt.Sprintf("/api/media?kind=image&comparison-id=%d", created.ID)); len(got) != tiles[0].Stack || !slices.Contains(got, more[0]) {
		t.Fatalf("the comparison's tile stands for %d items, deals %v", tiles[0].Stack, got)
	}
	// A compared upload stands for its comparison, though the gallery lists uploads apart.
	apitest.Exec(t, f, "UPDATE media SET origin = 'upload' WHERE id = ?", more[0])
	if got := apitest.IDs(t, f, "/api/media?kind=image&comparisons=1"); !slices.Equal(got, []int64{more[0], listed[0]}) {
		t.Fatalf("comparisons of uploads: %v", got)
	}
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	if left := apitest.IDs(t, f, "/api/media?kind=image&comparisons=1"); !slices.Equal(left, listed[:1]) {
		t.Fatalf("an archived comparison still lists: %v", left)
	}
}

func TestGalleryListsUploadsApartAndCountsWhatItLists(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "Creek", Params: "{}", Width: 64, Height: 64, Created: 2000},
		{Kind: "video", Prompt: "Surf", Params: "{}", Width: 64, Height: 64, Created: 3000}, {Kind: "image", Prompt: "Upload", Params: "{}", Width: 64, Height: 64, Created: 4000},
		{Kind: "image", Prompt: "Hidden", Params: "{}", Width: 64, Height: 64, Created: 7000}})
	apitest.Exec(t, f, "UPDATE media SET origin = 'upload' WHERE id = ?", items[3])
	apitest.Exec(t, f, "UPDATE media SET hidden = 1 WHERE id = ?", items[4])
	apitest.Request(t, f, "POST", "/api/gallery/views", `{"name":"Images","filters":{"kind":"image"}}`, nil, 201).Body.Close()
	views := apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200))
	months := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?period=month&kind=image", "", nil, 200))
	if got := apitest.IDs(t, f, "/api/media?kind=image"); !slices.Equal(got, []int64{items[1], items[0]}) || views[0].Count != 2 || len(months) != 1 || months[0].Items != 2 {
		t.Fatalf("gallery %v, view %+v, timeline %+v", got, views, months)
	}
	if got := apitest.IDs(t, f, "/api/media?origin=upload"); !slices.Equal(got, []int64{items[3]}) {
		t.Errorf("uploads: got %v", got)
	}
}

// Every imported item — uploads, shares, URL imports, Reddit and Civitai, with or without a prompt —
// stays out of the default gallery and lists under Imported, while Uploads holds direct uploads, shares and URL imports.
func TestImportedItemsStayOutOfDefaultGallery(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "Generated", Params: "{}", Width: 64, Height: 64, Created: 1000},
		{Kind: "image", Prompt: "Uploaded", Params: "{}", Width: 64, Height: 64, Created: 2000},
		{Kind: "image", Params: "{}", Width: 64, Height: 64, Created: 3000},
		{Kind: "image", Params: "{}", Width: 64, Height: 64, Created: 4000},
		{Kind: "image", Prompt: "A heron in ink wash", Params: "{}", Width: 64, Height: 64, Created: 5000},
		{Kind: "image", Prompt: "URL import", Params: "{}", Width: 64, Height: 64, Created: 6000},
	})
	apitest.Exec(t, f, "UPDATE media SET origin = 'upload' WHERE id = ?", items[1])
	apitest.Exec(t, f, "UPDATE media SET origin = 'reddit' WHERE id = ?", items[2])
	apitest.Exec(t, f, "UPDATE media SET origin = 'civitai' WHERE id IN (?, ?)", items[3], items[4])
	apitest.Exec(t, f, "UPDATE media SET origin = 'import' WHERE id = ?", items[5])
	if got := apitest.IDs(t, f, "/api/media?kind=image"); !slices.Equal(got, []int64{items[0]}) {
		t.Errorf("gallery: got %v, want only the generated item", got)
	}
	if got := apitest.IDs(t, f, "/api/media?kind=image&imported=true"); !slices.Equal(got, []int64{items[5], items[4], items[3], items[2], items[1]}) {
		t.Errorf("imported: got %v, want all five imported items", got)
	}
	if got := apitest.IDs(t, f, "/api/media?kind=image&uploads=true"); !slices.Equal(got, []int64{items[5], items[1]}) {
		t.Errorf("uploads: got %v, want the upload and URL import", got)
	}
	if got := apitest.IDs(t, f, "/api/media?kind=image&imported=true&origin=reddit"); !slices.Equal(got, []int64{items[2]}) {
		t.Errorf("imported narrowed by origin: got %v", got)
	}
	// An origin asked for by name lists all of it.
	if got := apitest.IDs(t, f, "/api/media?kind=image&origin=civitai"); !slices.Equal(got, []int64{items[4], items[3]}) {
		t.Errorf("civitai: got %v", got)
	}
	counts := apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	if counts.All != 1 || counts.Imported != 5 || counts.Civitai != 2 || counts.Reddit != 1 || counts.Uploads != 2 {
		t.Errorf("counts: got %+v, want all=1 imported=5 civitai=2 reddit=1 uploads=2", counts)
	}
}

func mediaIDs(items []struct{ ID int64 }) []int64 {
	ids := make([]int64, len(items))
	for i, m := range items {
		ids[i] = m.ID
	}
	return ids
}

func sumItems(periods []listing.GalleryPeriod) (n int) {
	for _, p := range periods {
		n += p.Items
	}
	return n
}

func TestGalleryFoldsRunsAndListsUpscales(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "Jetty one", Set: "run", Params: "{}", Width: 64, Height: 64, Created: 1000},
		{Kind: "image", Prompt: "Jetty two", Set: "run", Params: "{}", Width: 64, Height: 64, Created: 2000},
		{Kind: "image", Prompt: "Pier", Set: "alone", Params: "{}", Width: 64, Height: 64, Created: 3000},
		{Kind: "image", Prompt: "Pier upscaled", Set: "alone", Params: "{}", Width: 128, Height: 128, Created: 4000},
	})
	apitest.Exec(t, f, "INSERT INTO sets (id, account_id, origin, created_at) SELECT 90, account_id, 'composer', 1000 FROM media WHERE id = ?", listed[0])
	apitest.Exec(t, f, "UPDATE media SET set_id = 90 WHERE id IN (?, ?)", listed[0], listed[1])
	apitest.Exec(t, f, "UPDATE media SET hidden = 1, action = 'upscale', parent_id = ? WHERE id = ?", listed[2], listed[3])

	// A run's newest item stands for it, with its count; an item outside a run stands alone.
	page := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?folded=1", "", nil, 200))
	if len(page.Items) != 2 || page.Items[0].ID != listed[2] || page.Items[1].ID != listed[1] || page.Items[1].Stack != 2 {
		t.Fatalf("folded listed %+v", page.Items)
	}
	// A chat's newest item stands for it likewise, and nothing else lists.
	apitest.Exec(t, f, "UPDATE media SET origin = 'chat', origin_ref = 'chat-1' WHERE id IN (?, ?)", listed[0], listed[1])
	page = apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?chats=1", "", nil, 200))
	if len(page.Items) != 1 || page.Items[0].ID != listed[1] || page.Items[0].Stack != 2 {
		t.Fatalf("chats listed %+v", page.Items)
	}
	if got := apitest.IDs(t, f, "/api/media"); !slices.Equal(got, []int64{listed[2], listed[1], listed[0]}) {
		t.Fatalf("an upscale listed unasked: %v", got)
	}
	if got := apitest.IDs(t, f, "/api/media?upscales=1"); !slices.Equal(got, []int64{listed[3], listed[2], listed[1], listed[0]}) {
		t.Fatalf("upscales as items listed %v", got)
	}
	// An upscale leaves with its original.
	apitest.Exec(t, f, "UPDATE media SET deleted_at = 5000 WHERE id = ?", listed[2])
	if got := apitest.IDs(t, f, "/api/media?upscales=1"); !slices.Equal(got, []int64{listed[1], listed[0]}) {
		t.Fatalf("a deleted original's upscale listed: %v", got)
	}
}

func TestGalleryFiltersByModelFamily(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			_, _ = io.WriteString(w, `{"object":"list","data":[
				{"id":"sdxl-a","state":"cold","metadata":{"brand":"SDXL","family_name":"sdxl"},"capabilities":{"image_generation":true}},
				{"id":"sdxl-b","state":"cold","metadata":{"brand":"SDXL","family_name":"sdxl"},"capabilities":{"image_generation":true}},
				{"id":"flux-dev","state":"cold","metadata":{"brand":"Flux 2","family_name":"flux2"},"capabilities":{"image_generation":true}}
			]}`)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	items := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "Gum trees", Params: "{}", Width: 64, Height: 64, Created: 1000},
		{Kind: "image", Prompt: "Creek", Params: "{}", Width: 64, Height: 64, Created: 2000},
		{Kind: "image", Prompt: "Dunes", Params: "{}", Width: 64, Height: 64, Created: 3000},
		{Kind: "image", Prompt: "Cloud reef", Params: "{}", Width: 64, Height: 64, Created: 4000},
	})
	apitest.Exec(t, f, "UPDATE media SET model = 'sdxl-a' WHERE id = ?", items[0])
	apitest.Exec(t, f, "UPDATE media SET model = 'sdxl-b' WHERE id = ?", items[1])
	apitest.Exec(t, f, "UPDATE media SET model = 'flux-dev' WHERE id = ?", items[2])
	apitest.Exec(t, f, "UPDATE media SET model = 'grok-imagine-image-2.0' WHERE id = ?", items[3])

	for path, want := range map[string][]int64{
		"family=sdxl":                {items[1], items[0]},
		"family=flux2":               {items[2]},
		"family=grok-imagine":        {items[3]},
		"family=sdxl&family=flux2":   {items[2], items[1], items[0]},
		"family=sdxl&model=sdxl-a":   {items[0]},
		"family=sdxl&model=flux-dev": {},
		"family=nonexistent":         {},
	} {
		if got := apitest.IDs(t, f, "/api/media?"+path); !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", path, got, want)
		}
	}
	if ids := apitest.ReadJSON[struct{ IDs []int64 }](t, apitest.Request(t, f, "GET", "/api/media?ids=true&family=sdxl", "", nil, 200)); !slices.Equal(ids.IDs, []int64{items[0], items[1]}) {
		t.Fatalf("ids=true&family=sdxl: %v", ids.IDs)
	}
	if days := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?period=day&family=sdxl", "", nil, 200)); len(days) != 1 || days[0].Items != 2 {
		t.Fatalf("timeline family=sdxl: %+v", days)
	}

	facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
	wantFamilies := []listing.FacetValue{
		{Value: "sdxl", Count: 2, Label: "SDXL"},
		{Value: "flux2", Count: 1, Label: "Flux 2"},
		{Value: "grok-imagine", Count: 1, Label: "Grok Imagine"},
	}
	if !slices.Equal(facets.Families, wantFamilies) {
		t.Fatalf("facets.Families: got %+v, want %+v", facets.Families, wantFamilies)
	}
	// Selecting one family narrows Models to it while keeping sibling families selectable.
	narrowed := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters?family=sdxl", "", nil, 200))
	if !slices.Equal(narrowed.Families, wantFamilies) || len(narrowed.Models) != 2 {
		t.Fatalf("facets with family=sdxl: families=%+v models=%+v", narrowed.Families, narrowed.Models)
	}

	view := apitest.ReadJSON[listing.View](t, apitest.Request(t, f, "POST", "/api/gallery/views",
		`{"name":"SDXL & Cloud","filters":{"families":["sdxl","grok-imagine"]}}`, nil, 201))
	views := apitest.ReadJSON[[]listing.View](t, apitest.Request(t, f, "GET", "/api/gallery/views", "", nil, 200))
	if view.Count != 3 || len(views) != 1 || views[0].Count != 3 {
		t.Fatalf("saved view count by family: %+v %+v", view, views)
	}
}

// Families that read the same are one choice, which keeps every one's items whichever key is chosen.
func TestGalleryJoinsFamiliesThatReadTheSame(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"object":"list","data":[
			{"id":"h3-a","state":"cold","metadata":{"brand":"MiniMax H3","family_name":"h3"},"capabilities":{"video_generation":true}},
			{"id":"h3-b","state":"cold","metadata":{"brand":"MiniMax H3","family_name":"minimax-h3"},"capabilities":{"video_generation":true}}
		]}`)
	}))
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	items := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "video", Prompt: "Gum trees", Params: "{}", Width: 64, Height: 64, Created: 1000},
		{Kind: "video", Prompt: "Creek", Params: "{}", Width: 64, Height: 64, Created: 2000},
	})
	apitest.Exec(t, f, "UPDATE media SET model = 'h3-a' WHERE id = ?", items[0])
	apitest.Exec(t, f, "UPDATE media SET model = 'h3-b' WHERE id = ?", items[1])
	for query, value := range map[string]string{"": "h3", "?family=h3": "h3", "?family=minimax-h3": "minimax-h3"} {
		facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters"+query, "", nil, 200))
		if want := []listing.FacetValue{{Value: value, Count: 2, Label: "MiniMax H3"}}; !slices.Equal(facets.Families, want) {
			t.Errorf("families for %q: got %+v, want %+v", query, facets.Families, want)
		}
		if got := apitest.IDs(t, f, "/api/media"+query); len(got) != 2 {
			t.Errorf("items for %q: %v", query, got)
		}
	}
}
