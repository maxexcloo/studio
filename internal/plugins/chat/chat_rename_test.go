package chat_test

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Renaming a chat renames what it made, so a Runs heading shows the chat's present title.
func TestRenamingAChatRenamesItsResults(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/chat/conversations"
	c := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201))
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "A fox", Params: `{}`, Width: 1024, Height: 1024, Created: 1}, {Kind: "image", Prompt: "A wren", Params: `{}`, Width: 1024, Height: 1024, Created: 2}})
	apitest.Exec(t, f, "UPDATE media SET origin = 'chat', origin_ref = ?, origin_detail = 'New Chat' WHERE id = ?", c.ID, listed[0])
	apitest.Exec(t, f, "UPDATE media SET origin = 'chat', origin_ref = 'another', origin_detail = 'Birds' WHERE id = ?", listed[1])
	apitest.Request(t, f, "PUT", base+"/"+c.ID, `{"title":"Foxes"}`, nil, 200).Body.Close()
	for _, item := range apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?origin=chat", "", nil, 200)).Items {
		if want := map[int64]string{listed[0]: "Foxes", listed[1]: "Birds"}[item.ID]; item.OriginDetail != want {
			t.Errorf("item %d is from %q, want %q", item.ID, item.OriginDetail, want)
		}
	}
}
