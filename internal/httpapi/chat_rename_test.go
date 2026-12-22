package httpapi_test

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// Renaming a chat renames what it made, so a Runs heading shows the chat's present title.
func TestRenamingAChatRenamesItsResults(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/chat/conversations"
	c := readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201))
	items := addItems(t, f, []fixtureItem{{"image", "A fox", "", `{}`, 1024, 1024, 1}, {"image", "A wren", "", `{}`, 1024, 1024, 2}})
	exec(t, f, "UPDATE media SET origin = 'chat', origin_ref = ?, origin_detail = 'New Chat' WHERE id = ?", c.ID, items[0])
	exec(t, f, "UPDATE media SET origin = 'chat', origin_ref = 'another', origin_detail = 'Birds' WHERE id = ?", items[1])
	request(t, f, "PUT", base+"/"+c.ID, `{"title":"Foxes"}`, nil, 200).Body.Close()
	for _, item := range readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?origin=chat", "", nil, 200)).Items {
		if want := map[int64]string{items[0]: "Foxes", items[1]: "Birds"}[item.ID]; item.OriginDetail != want {
			t.Errorf("item %d is from %q, want %q", item.ID, item.OriginDetail, want)
		}
	}
}
