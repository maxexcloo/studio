package mcp_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// An MCP client organises the gallery as its menus do: collections and saved views by name, a
// result set's title, the account's characters, public links and notifications.
func TestMCPOrganisesGalleryAndCharacters(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "mcp": mcp.Plugin{}, "shares": shares.Plugin{}, "push": push.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"chat": {Enabled: true}, "shares": {Enabled: true}, "push": {Enabled: true}},
		func(s *plugin.Services) { s.DataDir = t.TempDir() })
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string, target any) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if target != nil {
			if reply.IsError {
				t.Fatalf("%s failed: %+v", name, reply)
			}
			if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
				t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
			}
		}
		return reply
	}
	events := apitest.Stream(t, f, "")
	call("generate", fmt.Sprintf(`{"prompt":"a gum tree","models":[%q]}`, radiancefake.ImageModel), &struct{}{})
	made := apitest.ReadJSONBytes[jobs.Job](t, apitest.EventOf(t, events, "job.done").Data).Results[0]

	var collection listing.Collection
	call("gallery", fmt.Sprintf(`{"action":"collect","ids":[%d],"collection":"Gum Trees"}`, made.ID), &collection)
	if collection.Name != "Gum Trees" || collection.Count != 1 {
		t.Fatalf("collect should make the collection: %+v", collection)
	}
	var found struct {
		Total       int
		Collections []string
	}
	call("search", `{"collection":"gum trees"}`, &found)
	if found.Total != 1 || len(found.Collections) != 1 {
		t.Fatalf("search by collection name: %+v", found)
	}
	call("gallery", `{"action":"rename_collection","collection":"Gum Trees","name":"Eucalypts"}`, &collection)
	call("gallery", fmt.Sprintf(`{"action":"uncollect","ids":[%d],"collection":"Eucalypts"}`, made.ID), &collection)
	if collection.Name != "Eucalypts" || collection.Count != 0 {
		t.Fatalf("rename and uncollect: %+v", collection)
	}
	call("gallery", `{"action":"delete_collection","collection":"Eucalypts"}`, &struct{}{})
	if rows, err := f.DB.Listing.Collections(t.Context(), 1); err != nil || len(rows) != 0 {
		t.Fatalf("delete_collection left %+v %v", rows, err)
	}

	var view struct {
		Name  string
		Count int
	}
	call("gallery", `{"action":"save_view","view":"Images","filters":{"kind":"image"}}`, &view)
	if view.Name != "Images" || view.Count != 1 {
		t.Fatalf("save_view: %+v", view)
	}
	call("search", `{"view":"images"}`, &found)
	if found.Total != 1 {
		t.Fatalf("search by the saved view: %+v", found)
	}
	call("search", `{"days":7}`, &found)
	if found.Total != 1 {
		t.Fatalf("search the last week: %+v", found)
	}
	call("search", `{"min_seconds":1}`, &found)
	if found.Total != 0 {
		t.Fatalf("search by length kept a still image: %+v", found)
	}
	call("gallery", `{"action":"rename_view","view":"images","name":"Pictures"}`, &view)
	call("search", `{"view":"Pictures"}`, &found)
	if view.Name != "Pictures" || found.Total != 1 {
		t.Fatalf("rename_view lost the view's filters: %+v %+v", view, found)
	}
	call("gallery", `{"action":"delete_view","view":"Pictures"}`, &struct{}{})
	if views, err := f.DB.Listing.Views(t.Context(), 1); err != nil || len(views) != 0 {
		t.Fatalf("delete_view left %+v %v", views, err)
	}

	item, err := f.DB.Items.Media(t.Context(), 1, made.ID)
	if err != nil || item.SetID == nil {
		t.Fatalf("the generated item should have a set: %+v %v", item, err)
	}
	var set items.GallerySet
	call("gallery", fmt.Sprintf(`{"action":"set","set":%d,"title":"Gums","pinned":true}`, *item.SetID), &set)
	if set.Title != "Gums" {
		t.Fatalf("set title: %+v", set)
	}

	// A recipe runs by name with the call's own arguments over it; one that needs a stand-in waits
	// until the user agrees.
	var recipe settings.Recipe
	call("recipes", fmt.Sprintf(`{"action":"save","name":"Gum","id":%d,"settings":{"steps":9,"size":"512x768","loras":[{"name":%q,"strength":0.4}]}}`, made.ID, radiancefake.Adapter), &recipe)
	var queued struct {
		Jobs []struct {
			ID    int64
			Model string
		}
	}
	call("generate", `{"prompt":"a banksia","recipe":"gum","steps":11}`, &queued)
	if sent := apitest.RequestOf(t, f, queued.Jobs[0].ID); recipe.Model != radiancefake.ImageModel || string(sent["num_inference_steps"]) != "11" || string(sent["size"]) != `"512x768"` || !strings.Contains(string(sent["loras"]), radiancefake.Adapter+":0.4") {
		t.Fatalf("generate with a recipe sent %s", sent)
	}
	call("reuse", fmt.Sprintf(`{"ids":[%d],"recipe":"Gum"}`, made.ID), &queued)
	if sent := apitest.RequestOf(t, f, queued.Jobs[0].ID); string(sent["num_inference_steps"]) != "9" || string(sent["prompt"]) != `"a gum tree"` {
		t.Fatalf("reuse with a recipe sent %s", sent)
	}
	// Its LoRAs alone leave the model and settings to the call or the item, as a recipe without a model does.
	lorasOnly := func(call string) {
		t.Helper()
		sent := apitest.RequestOf(t, f, queued.Jobs[0].ID)
		if queued.Jobs[0].Model != radiancefake.ImageModel || string(sent["num_inference_steps"]) == "9" || !strings.Contains(string(sent["loras"]), radiancefake.Adapter+":0.4") {
			t.Fatalf("%s with a recipe's LoRAs alone sent %s", call, sent)
		}
	}
	call("generate", fmt.Sprintf(`{"prompt":"a wattle","models":[%q],"recipe":"Gum","recipe_loras_only":true}`, radiancefake.ImageModel), &queued)
	lorasOnly("generate")
	apitest.Request(t, f, "PUT", "/api/library/recipes", fmt.Sprintf(`{"name":"Wash","kind":"","model":"","settings":{"loras":[{"name":%q,"strength":0.4}]}}`, radiancefake.Adapter), nil, 200).Body.Close()
	call("generate", `{"prompt":"a grevillea","recipe":"Wash"}`, &queued)
	lorasOnly("generate on no named model")
	call("reuse", fmt.Sprintf(`{"ids":[%d],"recipe":"Wash"}`, made.ID), &queued)
	lorasOnly("reuse")
	apitest.Exec(t, f, "UPDATE recipes SET model='retired-image' WHERE name='Gum'")
	if reply := call("generate", `{"prompt":"a waratah","recipe":"Gum"}`, nil); !reply.IsError || !strings.Contains(reply.Content[0].Text, "no longer available. The closest replacement uses ") {
		t.Fatalf("a recipe whose model has gone: %+v", reply)
	}
	call("generate", `{"prompt":"a waratah","recipe":"Gum","recipe_closest":true}`, &struct{}{})
	call("delete_recipe", `{"name":"Gum"}`, &struct{}{})

	var saved characters.Character
	call("characters", fmt.Sprintf(`{"action":"save","name":"Ada","appearance":"tall, red hair","face":%d,"angle":%d}`, made.ID, made.ID), &saved)
	call("characters", `{"action":"save","name":"ada","appearance":"tall, grey hair"}`, &saved)
	if saved.Appearance != "tall, grey hair" || saved.Face != made.ID || saved.Angle != made.ID {
		t.Fatalf("a second save should update Ada, keeping her face: %+v", saved)
	}
	var shown struct {
		Items []struct{ Media items.Media }
	}
	call("search", `{"characters":["ada"]}`, &shown)
	if len(shown.Items) != 1 || shown.Items[0].Media.ID != made.ID {
		t.Fatalf("a search for Ada found %+v", shown)
	}
	if reply := call("search", `{"characters":["Nobody"]}`, nil); !reply.IsError {
		t.Fatalf("a search for nobody saved: %+v", reply)
	}
	var details []struct{ Characters []string }
	call("result", fmt.Sprintf(`{"action":"get","ids":[%d]}`, made.ID), &details)
	if len(details) != 1 || !slices.Equal(details[0].Characters, []string{"ada"}) {
		t.Fatalf("Ada's picture's details: %+v", details)
	}
	// A recipe, whole or its LoRAs alone, keeps who the item shows and joins who the call names.
	call("recipes", fmt.Sprintf(`{"action":"save","name":"Gouache","id":%d}`, made.ID), &recipe)
	for _, run := range [][2]string{
		{"reuse", fmt.Sprintf(`{"ids":[%d],"recipe":"Gouache"}`, made.ID)},
		{"reuse", fmt.Sprintf(`{"ids":[%d],"recipe":"Wash"}`, made.ID)},
		{"generate", `{"prompt":"a quay","recipe":"Gouache","characters":["ada"]}`},
		{"generate", `{"prompt":"a quay","recipe":"Wash","characters":["ada"]}`},
	} {
		call(run[0], run[1], &queued)
		if job, err := f.DB.Jobs.Job(t.Context(), 1, queued.Jobs[0].ID); err != nil || !slices.Equal(job.Characters, []int64{saved.ID}) {
			t.Errorf("%s %s shows %v, want Ada: %v", run[0], run[1], job.Characters, err)
		}
	}
	var cards prompts.CharacterCards
	call("characters", `{"action":"cards"}`, &cards)
	if len(cards.Cards) == 0 || cards.Cards[0].Aspect == "" {
		t.Fatalf("cards: %+v", cards)
	}
	call("characters", `{"action":"save","name":"Ada","new_name":"Ida"}`, &saved)
	if characters, err := f.DB.Characters.All(t.Context(), 1); err != nil || len(characters) != 1 || saved.Name != "Ida" || saved.Face != made.ID {
		t.Fatalf("renaming Ada should keep one character with her face: %+v %+v %v", saved, characters, err)
	}
	call("delete_character", `{"name":"Ida"}`, &struct{}{})
	if characters, err := f.DB.Characters.All(t.Context(), 1); err != nil || len(characters) != 0 {
		t.Fatalf("delete_character left %+v %v", characters, err)
	}

	// Every link shared is listed with what it opens, and revoked by its ID.
	var link struct{ ID, URL string }
	call("share", fmt.Sprintf(`{"id":%d}`, made.ID), &link)
	talk := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", "/api/plugins/chat/conversations/"+talk+"/messages", `{"content":"fixture:reply Hello"}`, nil, 202).Body.Close()
	var shared struct{ ID, URL string }
	call("share", fmt.Sprintf(`{"chat":%q}`, talk), &shared)
	if link.URL == "" || shared.URL == "" {
		t.Fatalf("share made %+v and %+v", link, shared)
	}
	// Unsigned links show once, so sharing the chat again says why it has none.
	var again struct{ ID, URL, Note string }
	call("share", fmt.Sprintf(`{"chat":%q}`, talk), &again)
	if again.ID != shared.ID || again.URL != "" || !strings.Contains(again.Note, "signing key") {
		t.Fatalf("sharing the chat again answered %+v", again)
	}
	type listed struct {
		ID, Kind, ChatID string
		EndsAt           int64
		Media            []int64
	}
	kinds := func() map[string]listed {
		var links []listed
		call("shared_links", `{"action":"list"}`, &links)
		out := map[string]listed{}
		for _, l := range links {
			out[l.ID] = l
		}
		return out
	}
	links := kinds()
	if item, c := links[link.ID], links[shared.ID]; item.Kind != "item" || !slices.Equal(item.Media, []int64{made.ID}) || c.Kind != "chat" || c.ChatID != talk {
		t.Fatalf("shared_links listed %+v", links)
	}
	for id := range links {
		call("shared_links", fmt.Sprintf(`{"action":"revoke","link":%q}`, id), &struct{}{})
	}
	if links := kinds(); len(links) != 0 {
		t.Fatalf("revoking left %+v", links)
	}
	call("share", fmt.Sprintf(`{"id":%d}`, made.ID), &link)
	call("share", fmt.Sprintf(`{"chat":%q}`, talk), &shared)
	if links := kinds(); len(links) != 2 {
		t.Fatalf("sharing again listed %+v", links)
	}
	call("shared_links", `{"action":"revoke_all"}`, &struct{}{})
	if links := kinds(); len(links) != 0 {
		t.Fatalf("revoke_all left %+v", links)
	}

	var notifications struct{ JobDone, JobFailed bool }
	call("notifications", `{}`, &notifications)
	failed := notifications.JobFailed
	call("notifications", `{"changes":{"jobDone":true}}`, &notifications)
	if !notifications.JobDone || notifications.JobFailed != failed {
		t.Fatalf("notifications should change only what it names: %+v", notifications)
	}
	if reply := call("notifications", `{"changes":{"jobsDone":true}}`, nil); !reply.IsError || !strings.Contains(reply.Content[0].Text, "jobsDone") {
		t.Fatalf("a misspelt setting should be refused: %+v", reply)
	}

	clips := make([]int64, 2)
	for i := range clips {
		body, err := os.ReadFile("../../radiancefake/testdata/video.mp4")
		if err != nil {
			t.Fatal(err)
		}
		clip, err := f.Files.Receive(t.Context(), io.NopCloser(bytes.NewReader(append(body, make([]byte, i)...))), 1, "clip.mp4", provenance.Origin{Kind: "upload"})
		if err != nil {
			t.Fatal(err)
		}
		clips[i] = clip.ID
	}
	var joined struct{ Media items.Media }
	call("gallery", fmt.Sprintf(`{"action":"join","ids":[%d,%d]}`, clips[1], clips[0]), &joined)
	if refs := joined.Media.Settings.References; joined.Media.Origin != "mcp" || joined.Media.Duration != 2 || len(refs) != 2 || refs[0].ID != clips[1] {
		t.Fatalf("join should make one video in the order given: %+v", joined.Media)
	}
	if reply := call("gallery", fmt.Sprintf(`{"action":"join","ids":[%d,%d]}`, clips[0], made.ID), nil); !reply.IsError {
		t.Fatal("a picture was joined")
	}
}
