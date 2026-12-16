package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Regenerating a reply or editing a message keeps the earlier version beside the new one; the thread
// and the model's context follow the version shown, and deleting a version shows the newest other.
func TestChatKeepsVersions(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	idle := func() {
		t.Helper()
		for !strings.Contains(string(eventOf(t, ev, "chat.turn").data), `"status":"idle"`) {
		}
	}
	type message struct {
		ID       int64
		Content  string
		Versions *struct{ Index, Count int }
	}
	read := func() []message {
		return readJSON[struct{ Messages []message }](t, request(t, f, "GET", path, "", nil, 200)).Messages
	}
	thread := func() string {
		out := []string{}
		for _, m := range read() {
			if m.Versions != nil {
				m.Content += fmt.Sprintf(" (%d of %d)", m.Versions.Index, m.Versions.Count)
			}
			out = append(out, m.Content)
		}
		return strings.Join(out, ", ")
	}
	expect := func(want string) {
		t.Helper()
		if got := thread(); got != want {
			t.Fatalf("thread:\n got %s\nwant %s", got, want)
		}
	}
	for _, content := range []string{"fixture:reply A.", "fixture:reply B."} {
		request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":%q}`, content), nil, 202).Body.Close()
		idle()
	}
	first := read()

	request(t, f, "POST", path+"/regenerate", fmt.Sprintf(`{"messageId":%d}`, first[1].ID), nil, 202).Body.Close()
	idle()
	expect("fixture:reply A., A. (2 of 2)")
	request(t, f, "POST", fmt.Sprintf("%s/messages/%d/version", path, first[1].ID), "", nil, 200).Body.Close()
	expect("fixture:reply A., A. (1 of 2), fixture:reply B., B.")

	request(t, f, "PUT", fmt.Sprintf("%s/messages/%d", path, first[2].ID), `{"content":"fixture:history"}`, nil, 202).Body.Close()
	idle()
	expect("fixture:reply A., A. (1 of 2), fixture:history (2 of 2), fixture:reply A.|fixture:history")

	edited := read()[2]
	request(t, f, "DELETE", fmt.Sprintf("%s/messages/%d", path, edited.ID), "", nil, 204).Body.Close()
	expect("fixture:reply A., A. (1 of 2), fixture:reply B., B.")
	request(t, f, "DELETE", fmt.Sprintf("%s/messages/%d", path, first[1].ID), "", nil, 204).Body.Close()
	expect("fixture:reply A., A.")
	if moved := read(); slices.ContainsFunc(moved, func(m message) bool { return m.ID == first[2].ID }) {
		t.Fatalf("the deleted version's later turns should go with it: %+v", moved)
	}
	request(t, f, "POST", fmt.Sprintf("%s/messages/%d/version", path, first[1].ID), "", nil, 400).Body.Close()
}
