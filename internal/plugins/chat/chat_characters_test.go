package chat_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type keeping struct {
	ID         string
	Characters []int64
}

// A chat keeps only its account's characters, in the order picked, through a fork, until each is
// deleted.
func TestChatKeepsCharacters(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	character := func(name string) int64 {
		return apitest.ReadJSON[characters.Character](t, apitest.Request(t, f, "POST", "/api/characters", fmt.Sprintf(`{"name":%q,"appearance":"a cook"}`, name), nil, 200)).ID
	}
	ada, ben := character("Ada"), character("Ben")
	apitest.Exec(t, f, `INSERT INTO accounts(id,subject,name) VALUES (900,'other','Other')`)
	apitest.Exec(t, f, `INSERT INTO characters(id,account_id,name,appearance) VALUES (900,900,'Theirs','a baker')`)

	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[keeping](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	put := func(ids string, status int) {
		apitest.Request(t, f, "PUT", path, `{"characters":`+ids+`}`, nil, status).Body.Close()
	}
	read := func(path string) []int64 {
		return apitest.ReadJSON[struct{ Conversation keeping }](t, apitest.Request(t, f, "GET", path, "", nil, 200)).Conversation.Characters
	}
	put(fmt.Sprintf("[%d,%d]", ben, ada), 200)
	put("[900]", 400)
	put("[1,2,3,4,5]", 400)
	if got := read(path); !slices.Equal(got, []int64{ben, ada}) {
		t.Fatalf("kept %v", got)
	}
	// Another setting leaves them.
	apitest.Request(t, f, "PUT", path, `{"variety":"low"}`, nil, 200).Body.Close()

	ev := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"fixture:system"}`, nil, 202).Body.Close()
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	thread := apitest.ReadJSON[struct {
		Messages []struct {
			ID      int64
			Content string
		}
	}](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if system := thread.Messages[1].Content; !strings.Contains(system, "- Ben: a cook\n- Ada: a cook") {
		t.Fatalf("the model was told %q", system)
	}
	forked := apitest.ReadJSON[keeping](t, apitest.Request(t, f, "POST", path+"/fork", fmt.Sprintf(`{"messageId":%d}`, thread.Messages[1].ID), nil, 201))
	if got := read(base + "/" + forked.ID); !slices.Equal(got, []int64{ben, ada}) {
		t.Fatalf("the fork kept %v", got)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/characters/", ben), "", nil, 204).Body.Close()
	if got := read(path); !slices.Equal(got, []int64{ada}) {
		t.Fatalf("kept %v after one was deleted", got)
	}
	put("[]", 200)
	if got := read(path); len(got) != 0 {
		t.Fatalf("kept %v once emptied", got)
	}
}

// What a chat generates shows the characters it keeps, their pictures after the request's own,
// unless the call says who it shows; Chat's own tool changes who it keeps.
func TestChatGeneratesWithItsCharacters(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	image := apitest.FixtureItem{Kind: "image", Width: 512, Height: 512}
	items := apitest.AddItems(t, f, []apitest.FixtureItem{image, image, image, image})
	for _, body := range []string{
		fmt.Sprintf(`{"name":"Ada","appearance":"a tall cook","face":%d,"body":%d}`, items[0], items[1]),
		fmt.Sprintf(`{"name":"Ben","appearance":"a short baker","face":%d}`, items[2]),
	} {
		apitest.Request(t, f, "POST", "/api/characters", body, nil, 200).Body.Close()
	}
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[keeping](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	call := func(tool string, args map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(args)
		body, _ := json.Marshal(map[string]any{"content": "fixture:tool " + tool + " " + string(raw)})
		apitest.Request(t, f, "POST", path+"/messages", string(body), nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
	}
	newest := func() (string, []provenance.Reference, []int64) {
		t.Helper()
		var id int64
		for _, j := range apitest.ReadJSON[struct{ Items []jobs.Job }](t, apitest.Request(t, f, "GET", "/api/jobs", "", nil, 200)).Items {
			id = max(id, j.ID)
		}
		var prompt string
		if err := json.Unmarshal(apitest.RequestOf(t, f, id)["prompt"], &prompt); err != nil {
			t.Fatal(err)
		}
		job, err := f.DB.Jobs.JobRequest(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		return prompt, apitest.ReferencesOf(t, f, id), job.Characters
	}
	call("chat_characters", map[string]any{"characters": []string{"ada", "Ben"}})
	for _, test := range []struct {
		name, prompt string
		args         map[string]any
		pictures     []int64
		shown        int
	}{
		{"kept", "a tall cook\n\na short baker\n\nAt a market", map[string]any{"prompt": "At a market", "models": []string{radiancefake.ImageModel}}, []int64{items[0], items[2], items[1]}, 2},
		{"beside a reference", "a tall cook\n\na short baker\n\nOn a pier", map[string]any{"prompt": "On a pier", "models": []string{radiancefake.ImageModel}, "references": []int64{items[3]}}, []int64{items[3], items[0], items[2], items[1]}, 2},
		{"left out", "An empty street", map[string]any{"prompt": "An empty street", "models": []string{radiancefake.ImageModel}, "characters": []string{}}, nil, 0},
		{"one named", "a short baker\n\nIn a kitchen", map[string]any{"prompt": "In a kitchen", "models": []string{radiancefake.ImageModel}, "characters": []string{"Ben"}}, []int64{items[2]}, 1},
		{"a video that starts from a frame", "a tall cook\n\na short baker\n\nThey walk", map[string]any{"prompt": "They walk", "kind": "video", "models": []string{radiancefake.VideoModel}}, nil, 2},
	} {
		call("generate", test.args)
		prompt, references, shown := newest()
		if len(shown) != test.shown {
			t.Errorf("%s: shows %v, want %d", test.name, shown, test.shown)
		}
		var pictures []int64
		for _, r := range references {
			pictures = append(pictures, r.ID)
		}
		if prompt != test.prompt || !slices.Equal(pictures, test.pictures) {
			t.Errorf("%s: prompt %q, pictures %v; want %q, %v", test.name, prompt, pictures, test.prompt, test.pictures)
		}
	}
}
