package dream_test

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A chat attached to a project is listed with it, hears the project's brief with every request
// and stops hearing it once detached.
func TestDreamAttachesAChatToAProject(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1}}, "taste": {Enabled: true}}), "fixture-image")
	ev := apitest.Stream(t, f, "")
	id := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"model":"fixture-chat"}`, nil, 201)).ID
	project := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", dreamAPI+"/projects",
		`{"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef","avoid":"boats"},"constraints":{"noLoras":true}}`, nil, 201)).ID
	system := func() string {
		t.Helper()
		path := "/api/plugins/chat/conversations/" + id
		apitest.Request(t, f, "POST", path+"/messages", `{"content":"fixture:system"}`, nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
		messages := apitest.ReadJSON[struct{ Messages []struct{ Content string } }](t, apitest.Request(t, f, "GET", path, "", nil, 200)).Messages
		return messages[len(messages)-1].Content
	}
	attached := func() []struct {
		ChatID    string
		ProjectID int64
	} {
		return apitest.ReadJSON[struct {
			Chats []struct {
				ChatID    string
				ProjectID int64
			}
		}](t, apitest.Request(t, f, "GET", dreamAPI+"/chats", "", nil, 200)).Chats
	}

	apitest.Request(t, f, "PUT", dreamAPI+"/chats/missing", fmt.Sprintf(`{"projectId":%d}`, project), nil, 404).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/chats/"+id, fmt.Sprintf(`{"projectId":%d}`, project), nil, 204).Body.Close()
	if list := attached(); len(list) != 1 || list[0].ChatID != id || list[0].ProjectID != project {
		t.Fatalf("the attached chat should be listed with its project: %+v", list)
	}
	if said := system(); !strings.Contains(said, "project Reef") || !strings.Contains(said, "Brief: a moonlit reef") ||
		!strings.Contains(said, "Avoid: boats") || !strings.Contains(said, "Use no LoRAs.") {
		t.Fatalf("an attached chat should hear its project's brief: %s", said)
	}
	apitest.Request(t, f, "DELETE", dreamAPI+"/chats/"+id, "", nil, 204).Body.Close()
	if said := system(); len(attached()) != 0 || strings.Contains(said, "moonlit reef") {
		t.Fatalf("a detached chat should hear no brief: %s", said)
	}
}
