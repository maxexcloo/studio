package storyboard_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/storyboard"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/characters"
)

const boards = "/api/plugins/storyboard/storyboards"

type shot struct {
	ID         int64
	Prompt     string
	Camera     string
	Seconds    int
	Length     float64
	Characters []struct {
		ID   int64
		Name string
	}
	Still    *struct{ ID int64 }
	Stale    bool
	Approved bool
	Job      *struct {
		ID     int64
		Status string
	}
	Clip      *struct{ ID int64 }
	ClipStale bool
	ClipJob   *struct {
		ID     int64
		Status string
	}
}

type board struct {
	ID      int64
	Title   string
	Shots   []shot
	Length  float64
	Lengths []float64
	Writing bool
	App     string

	Video      *struct{ ID int64 }
	VideoStale bool
	VideoError string
	Joining    bool
}

func ids(b board) []int64 {
	var out []int64
	for _, s := range b.Shots {
		out = append(out, s.ID)
	}
	return out
}

func studio(t *testing.T, dir string) apitest.Fixture {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudioIn(t, dir, upstream.URL,
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "mcp": mcp.Plugin{}, "storyboard": storyboard.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "storyboard": {Enabled: true}, "taste": {Enabled: true},
			"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	// Studio's own Fast pick, the cold fixture, makes no pictures.
	apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"imageModel":%q}`, radiancefake.ImageModel), nil, 200).Body.Close()
	return f
}

func send(t *testing.T, f apitest.Fixture, method, path, body string, status int) board {
	t.Helper()
	return apitest.ReadJSON[board](t, apitest.Request(t, f, method, path, body, nil, status))
}

// A storyboard's shots are written from its brief, edited one at a time, reordered and deleted, and
// outlive a restart.
func TestAStoryboardIsWrittenEditedAndKept(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	f := studio(t, dir)
	mara, err := f.DB.Characters.SaveCharacter(t.Context(), 1, characters.Character{Name: "Mara", Appearance: "a tall woman with silver hair"})
	if err != nil {
		t.Fatal(err)
	}
	made := send(t, f, "POST", boards, `{}`, 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	apitest.Request(t, f, "POST", path+"/write", `{}`, nil, 400).Body.Close()
	send(t, f, "PATCH", path, fmt.Sprintf(`{"brief":"A ferry leaves at dawn","characters":[%d]}`, mara.ID), 200)
	wrote := send(t, f, "POST", path+"/write", `{"count":3}`, 200)
	if wrote.Title != "Harbor at Dawn" || wrote.Writing || len(wrote.Shots) != 3 || wrote.Shots[0].Seconds != 4 || wrote.Shots[0].Camera == "" ||
		len(wrote.Shots[0].Characters) != 1 || wrote.Shots[0].Characters[0].ID != mara.ID || len(wrote.Shots[1].Characters) != 0 {
		t.Fatalf("written: %+v", wrote)
	}
	var history string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT group_concat(history) FROM storyboard_shots").Scan(&history)
	}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Count(history, `"step":"written","model":"`+radiancefake.ChatModel+`"`); got != 3 {
		t.Errorf("%d of 3 shots say which model wrote them: %s", got, history)
	}
	// Writing again takes the place of its shots only when asked to.
	apitest.Request(t, f, "POST", path+"/write", `{}`, nil, 409).Body.Close()

	edited := send(t, f, "PATCH", fmt.Sprintf("%s/shots/%d", path, wrote.Shots[1].ID), `{"prompt":"Gulls lift off the pier","seconds":7}`, 200)
	if edited.Shots[1].Prompt != "Gulls lift off the pier" || edited.Shots[1].Seconds != 7 || edited.Shots[1].Camera != wrote.Shots[1].Camera ||
		edited.Shots[0].Prompt != wrote.Shots[0].Prompt || edited.Shots[2].Prompt != wrote.Shots[2].Prompt {
		t.Fatalf("edited: %+v", edited)
	}
	added := send(t, f, "POST", path+"/shots", `{"shots":[{"prompt":"The harbor empties"}]}`, 201)
	if len(added.Shots) != 4 || added.Shots[3].Seconds != 5 {
		t.Fatalf("added: %+v", added)
	}
	was := ids(added)
	order := []int64{was[3], was[0], was[2], was[1]}
	body, _ := json.Marshal(map[string]any{"shots": order})
	if moved := send(t, f, "PUT", path+"/order", string(body), 200); !slices.Equal(ids(moved), order) {
		t.Fatalf("moved: %v, not %v", ids(moved), order)
	}
	apitest.Request(t, f, "PUT", path+"/order", fmt.Sprintf(`{"shots":[%d]}`, was[0]), nil, 409).Body.Close()
	send(t, f, "DELETE", fmt.Sprintf("%s/shots/%d", path, was[2]), "", 200)
	for _, refused := range []string{`{"shots":[{"prompt":" "}]}`, `{"shots":[{"prompt":"x","seconds":61}]}`, `{"shots":[{"prompt":"x","characters":[999]}]}`} {
		apitest.Request(t, f, "POST", path+"/shots", refused, nil, 400).Body.Close()
	}

	// A deleted character leaves its shots.
	if err := f.DB.Characters.DeleteCharacter(t.Context(), 1, mara.ID); err != nil {
		t.Fatal(err)
	}
	again := studio(t, dir)
	kept := send(t, again, "GET", path, "", 200)
	if want := []int64{was[3], was[0], was[1]}; !slices.Equal(ids(kept), want) || len(kept.Shots[1].Characters) != 0 {
		t.Fatalf("after a restart: %+v", kept)
	}
	replaced := send(t, again, "POST", path+"/write", `{"count":2,"replace":true}`, 200)
	if len(replaced.Shots) != 2 || slices.Contains(was, replaced.Shots[0].ID) {
		t.Fatalf("replaced: %+v", replaced)
	}
	apitest.Request(t, again, "DELETE", path, "", nil, 204).Body.Close()
	apitest.Request(t, again, "GET", path, "", nil, 404).Body.Close()
}

func TestAStoryboardBelongsToItsAccount(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir())
	made := send(t, f, "POST", boards, `{"title":"Reef","shots":[{"prompt":"A reef"}]}`, 201)
	apitest.Exec(t, f, "INSERT INTO accounts(id,subject,name,role) VALUES (2,'other','Other','user')")
	apitest.Exec(t, f, "UPDATE storyboards SET account_id=2")
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	for _, call := range [][2]string{{"GET", ""}, {"PATCH", `{"title":"Mine"}`}, {"DELETE", ""}} {
		apitest.Request(t, f, call[0], path, call[1], nil, 404).Body.Close()
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("%s/shots/%d", path, made.Shots[0].ID), "", nil, 404).Body.Close()
	if list := apitest.ReadJSON[[]board](t, apitest.Request(t, f, "GET", boards, "", nil, 200)); len(list) != 0 {
		t.Fatalf("another account's: %+v", list)
	}
}

func TestMCPPlansAStoryboard(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir())
	if _, err := f.DB.Characters.SaveCharacter(t.Context(), 1, characters.Character{Name: "Mara", Appearance: "a tall woman"}); err != nil {
		t.Fatal(err)
	}
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string, fails bool) board {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if reply.IsError != fails || len(reply.Content) == 0 {
			t.Fatalf("%s %s: %+v", name, arguments, reply)
		}
		if fails {
			return board{}
		}
		return apitest.ReadJSONBytes[board](t, []byte(reply.Content[0].Text))
	}
	made := call("storyboard", `{"action":"create","title":"Pier","characters":["mara"],"shots":[{"prompt":"A pier","characters":["Mara"]},{"prompt":"A gull","seconds":3}]}`, false)
	if len(made.Shots) != 2 || made.Shots[0].Characters[0].Name != "Mara" || !strings.HasPrefix(made.App, "http") || !strings.HasSuffix(made.App, fmt.Sprintf("/storyboard/%d", made.ID)) {
		t.Fatalf("made: %+v", made)
	}
	// The fake's default video model makes 3 s, 48 frames, as 49.
	if made.Shots[1].Seconds != 3 || made.Shots[1].Length != 3.06 || made.Length <= 8 || made.Lengths != nil {
		t.Fatalf("lengths: %+v", made)
	}
	call("storyboard", `{"action":"create","characters":["Nobody"]}`, true)
	// The person may run its shots later, so none keeps what their taste never includes.
	call("edit_taste", `{"dislikes":{"refs":[{"kind":"words","id":"neon","never":true}]}}`, false)
	call("storyboard", `{"action":"create","shots":[{"prompt":"A pier","camera":"wide, past neon signs"}]}`, true)
	call("storyboard", fmt.Sprintf(`{"action":"edit_shot","id":%d,"shot":%d,"prompt":"A neon pier"}`, made.ID, made.Shots[0].ID), true)
	edited := call("storyboard", fmt.Sprintf(`{"action":"edit_shot","id":%d,"shot":%d,"camera":"wide, still"}`, made.ID, made.Shots[1].ID), false)
	if edited.Shots[1].Camera != "wide, still" || edited.Shots[1].Prompt != "A gull" {
		t.Fatalf("edited: %+v", edited)
	}
	moved := call("storyboard", fmt.Sprintf(`{"action":"order","id":%d,"order":[%d,%d]}`, made.ID, made.Shots[1].ID, made.Shots[0].ID), false)
	if moved.Shots[0].ID != made.Shots[1].ID {
		t.Fatalf("moved: %+v", moved)
	}
	call("storyboard", fmt.Sprintf(`{"action":"write","id":%d}`, made.ID), true)
	call("storyboard", fmt.Sprintf(`{"action":"make_stills","id":%d}`, made.ID), false)
	b := drawn(t, f, fmt.Sprintf("%s/%d", boards, made.ID))
	item, err := f.DB.Items.Media(t.Context(), 1, b.Shots[0].Still.ID)
	if err != nil || item.Origin != "mcp" || item.OriginRef != fmt.Sprintf("storyboard:%d", made.ID) {
		t.Fatalf("an MCP still: %+v, %v", item, err)
	}
	approved := call("storyboard", fmt.Sprintf(`{"action":"approve","id":%d,"stills":[%d]}`, made.ID, b.Shots[0].Still.ID), false)
	if !approved.Shots[0].Approved || approved.Shots[1].Approved {
		t.Fatalf("approved: %+v", approved)
	}
	if left := call("delete_storyboard", fmt.Sprintf(`{"id":%d,"shots":[%d]}`, made.ID, made.Shots[0].ID), false); len(left.Shots) != 1 {
		t.Fatalf("left: %+v", left)
	}
	call("storyboard", fmt.Sprintf(`{"action":"get","id":%d}`, made.ID), false)
	call("delete_storyboard", fmt.Sprintf(`{"id":%d}`, made.ID), false)
	call("storyboard", fmt.Sprintf(`{"action":"get","id":%d}`, made.ID), true)
}
