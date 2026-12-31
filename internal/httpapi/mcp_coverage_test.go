package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/plugins/storyboard"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// reach is the Chat and MCP tool that does what each route that changes something does, or, after
// "no: ", why none does. A new route fails TestEveryChangeHasATool until it is named here.
var reach = map[string]string{
	"POST /api/sign-in":         "no: signing in is the person's own, with their password",
	"POST /api/sign-in/set-up":  "no: setting up the first account happens in person",
	"POST /api/auth/logout":     "no: signing out is the session's own",
	"PUT /api/me/password":      "no: a password is changed in person",
	"PUT /api/me/username":      "no: a sign-in name is changed in person",
	"PATCH /api/me":             "no: a display name is changed in person",
	"DELETE /api/sessions":      "no: signing other devices out is a security step taken in person",
	"DELETE /api/sessions/{id}": "no: signing a device out is a security step taken in person",
	"PUT /api/me/features":      "no: a model must never turn uncensored models back on for a person; they switch it in Settings",
	"PATCH /api/preferences":    "set_preferences",
	"DELETE /api/preferences":   "set_preferences",
	"POST /api/prompts":         "no: the composer's recent prompts are its own picker; a client writes its prompts",
	"PATCH /api/prompts/{id}":   "no: the composer's recent prompts are its own picker; a client writes its prompts",
	"DELETE /api/prompts/{id}":  "no: the composer's recent prompts are its own picker; a client writes its prompts",
	"DELETE /api/prompts":       "no: the composer's recent prompts are its own picker; a client writes its prompts",

	"POST /api/jobs":                                "generate",
	"POST /api/jobs/check":                          "no: the composer's check before it runs; generate refuses what can't run",
	"POST /api/estimate":                            "no: the composer's wait estimate; generate answers with the wait",
	"DELETE /api/jobs/{id}":                         "control_queue",
	"PATCH /api/queue/position":                     "control_queue",
	"POST /api/jobs/{id}/retry":                     "control_queue",
	"POST /api/jobs/{id}/local":                     "control_queue",
	"POST /api/jobs/{id}/smaller":                   "control_queue",
	"PUT /api/queue":                                "control_queue",
	"DELETE /api/queue/failed":                      "control_queue",
	"POST /api/queue/retry-failed":                  "control_queue",
	"POST /api/queue/cancel":                        "no: Stop Everything stays a press on the screen; the owner ruled out a tool for it (#3866)",
	"POST /api/queue/groups/{group}/pause":          "control_queue",
	"POST /api/queue/groups/{group}/resume":         "control_queue",
	"POST /api/queue/groups/{group}/cancel":         "control_queue",
	"POST /api/queue/groups/{group}/cancel-waiting": "control_queue",
	"POST /api/queue/groups/{group}/retry-failed":   "control_queue",
	"POST /api/queue/groups/{group}/retry-held":     "control_queue",
	"DELETE /api/queue/groups/{group}/failed":       "control_queue",
	"PUT /api/queue/groups/{group}/speed":           "control_queue",

	"DELETE /api/media/{id}":                             "delete_media",
	"PATCH /api/media/{id}":                              "gallery",
	"PATCH /api/media/{id}/marks":                        "gallery",
	"PUT /api/media/{id}/verdict":                        "gallery",
	"DELETE /api/media/{id}/verdict":                     "gallery",
	"POST /api/media/{id}/report":                        "gallery",
	"POST /api/media/{id}/frames":                        "gallery",
	"POST /api/media/{id}/video-edit":                    "gallery",
	"POST /api/media/join":                               "gallery",
	"POST /api/media/bulk":                               "gallery",
	"POST /api/media/{id}/mask":                          "generate",
	"PUT /api/media/{id}/upscale":                        "gallery",
	"POST /api/media/import":                             "upload",
	"POST /api/media/import/url":                         "import",
	"POST /api/reference-assets/from-gallery":            "no: the composer's References shelf is its own picker; generate takes gallery IDs as references",
	"POST /api/reference-assets/upload":                  "upload",
	"PUT /api/sets/{set}":                                "gallery",
	"POST /api/gallery/collections":                      "gallery",
	"PUT /api/gallery/collections/{collection}":          "gallery",
	"DELETE /api/gallery/collections/{collection}":       "gallery",
	"POST /api/gallery/collections/{collection}/media":   "gallery",
	"DELETE /api/gallery/collections/{collection}/media": "gallery",
	"POST /api/gallery/views":                            "gallery",
	"PUT /api/gallery/views/{view}":                      "gallery",
	"DELETE /api/gallery/views/{view}":                   "gallery",
	"POST /api/characters":                               "characters",
	"POST /api/characters/pictures":                      "generate",
	"PUT /api/characters/{id}":                           "characters",
	"DELETE /api/characters/{id}":                        "delete_character",
	"POST /share":                                        "upload",

	"POST /api/admin/accounts":                  "no: a new account's sign-in name and password are credentials an administrator sets in person",
	"PATCH /api/admin/accounts/{id}":            "accounts",
	"DELETE /api/admin/accounts/{id}":           "delete_account",
	"DELETE /api/admin/accounts/{id}/gallery":   "delete_account",
	"PATCH /api/admin/accounts/{id}/work":       "accounts",
	"POST /api/admin/groups":                    "accounts",
	"PUT /api/admin/groups/{group}":             "accounts",
	"DELETE /api/admin/groups/{group}":          "delete_account",
	"PUT /api/admin/default-group":              "accounts",
	"PUT /api/admin/work":                       "set_settings",
	"PUT /api/admin/queue":                      "control_queue",
	"PUT /api/admin/queue/dream":                "control_queue",
	"POST /api/admin/jobs":                      "unfinished_items",
	"DELETE /api/admin/paused-models":           "maintenance",
	"POST /api/admin/services/{service}/pause":  "maintenance",
	"POST /api/admin/services/{service}/resume": "maintenance",
	"POST /api/admin/services/{service}/stop":   "maintenance",
	"POST /api/admin/gallery/descriptions":      "maintenance",
	"PUT /api/admin/settings/{key}":             "set_settings",
	"POST /api/admin/radiance/test":             "no: tests a candidate Radiance address before saving it",
	"POST /api/admin/restart":                   "maintenance",
	"POST /api/admin/update/check":              "maintenance",
	"POST /api/admin/update":                    "maintenance",
	"POST /api/admin/setup":                     "no: closes the setup steps, the screen's own state; set_settings and maintenance make every change in them",
	"POST /api/admin/benchmarks":                "no: a benchmark results file is uploaded from disk",
	"DELETE /api/admin/benchmarks/{id}":         "delete_benchmark",
	"POST /api/admin/benchmarks/run":            "maintenance",
	"DELETE /api/admin/benchmarks/run":          "maintenance",

	"POST /api/assistant":                 "rewrite_prompt",
	"POST /api/assistant/inspect":         "inspect_image",
	"POST /api/assistant/moodboard":       "moodboard",
	"POST /api/assistant/trail-step":      "no: a step of an Iterate trail on screen; edit and more_like_this make the same results outside one",
	"POST /api/assistant/animate":         "animate",
	"POST /api/assistant/animate/prompts": "no: a preview of Animate's motion prompts; a client writes its own and passes them to animate",
	"POST /api/assistant/edit":            "edit",
	"POST /api/assistant/more":            "more_like_this",

	"POST /api/plugins/chat/files":                                           "no: a Chat attachment; upload adds a file for MCP",
	"PUT /api/plugins/chat/presets":                                          "chat_presets",
	"DELETE /api/plugins/chat/presets":                                       "chat_presets",
	"POST /api/plugins/chat/conversations":                                   "no: Chat's own conversation; an MCP client keeps its own",
	"PUT /api/plugins/chat/conversations/{id}":                               "no: Chat's own conversation; an MCP client keeps its own",
	"DELETE /api/plugins/chat/conversations/{id}":                            "no: Chat's own conversation; an MCP client keeps its own",
	"PUT /api/plugins/chat/conversations/{id}/draft":                         "no: Chat's own conversation; an MCP client keeps its own",
	"PUT /api/plugins/chat/conversations/{id}/read":                          "no: where the person has read to, which their own viewing says",
	"POST /api/plugins/chat/conversations/{id}/fork":                         "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/messages":                     "no: Chat's own conversation; an MCP client keeps its own",
	"PUT /api/plugins/chat/conversations/{id}/messages/{messageId}":          "no: Chat's own conversation; an MCP client keeps its own",
	"DELETE /api/plugins/chat/conversations/{id}/messages/{messageId}":       "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/messages/{messageId}/steer":   "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/messages/{messageId}/version": "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/regenerate":                   "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/stop":                         "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/summary":                      "no: Chat's own conversation; an MCP client keeps its own",
	"POST /api/plugins/chat/conversations/{id}/calls/{callId}/run":           "no: the person approving a tool call in Chat",
	"POST /api/plugins/chat/conversations/{id}/calls/{callId}/allow":         "no: the person's own answer to an outside tool call held for them in the thread (#4555)",

	"POST /api/plugins/civitai/bookmarks":                   "civitai_save",
	"POST /api/plugins/civitai/lists":                       "civitai_save",
	"PUT /api/plugins/civitai/lists/{id}":                   "civitai_save",
	"DELETE /api/plugins/civitai/lists/{id}":                "civitai_save",
	"PUT /api/plugins/civitai/hides/{kind}/{key}":           "civitai_save",
	"DELETE /api/plugins/civitai/hides/{kind}/{key}":        "civitai_save",
	"PUT /api/plugins/civitai/places/{kind}/{key}":          "civitai_save",
	"DELETE /api/plugins/civitai/places/{kind}/{key}":       "civitai_save",
	"POST /api/plugins/civitai/sync":                        "civitai_save",
	"POST /api/plugins/civitai/media/{id}/import":           "civitai_save",
	"PUT /api/plugins/civitai/sync":                         "no: connecting a Civitai account takes its API key",
	"DELETE /api/plugins/civitai/sync":                      "no: disconnecting a Civitai account forgets its API key",
	"POST /api/plugins/civitai/model-versions/{id}/install": "civitai_install",
	"POST /api/plugins/civitai/runs":                        "civitai_install",
	"DELETE /api/plugins/civitai/runs/{id}":                 "civitai_install",
	"POST /api/plugins/civitai/updates/check":               "civitai_install",

	"POST /api/plugins/compare/comparisons":                                "variants",
	"PATCH /api/plugins/compare/comparisons/{id}":                          "variants",
	"DELETE /api/plugins/compare/comparisons/{id}":                         "variants",
	"POST /api/plugins/compare/comparisons/{id}/restore":                   "variants",
	"PUT /api/plugins/compare/comparisons/{id}/winner":                     "variants",
	"POST /api/plugins/compare/comparisons/{id}/again":                     "variants",
	"POST /api/plugins/compare/comparisons/{id}/continue":                  "variants",
	"POST /api/plugins/compare/comparisons/{id}/variants":                  "variants",
	"POST /api/plugins/compare/comparisons/{id}/variants/{position}/retry": "variants",

	"POST /api/plugins/dream/visit":                            "no: marks Dream seen, the page's own state",
	"PUT /api/plugins/dream/allocation":                        "judge_dream",
	"POST /api/plugins/dream/reset-limit":                      "judge_dream",
	"PUT /api/plugins/dream/cards/{id}/verdict":                "judge_dream",
	"DELETE /api/plugins/dream/cards/{id}/verdict":             "judge_dream",
	"POST /api/plugins/dream/cards/{id}/more":                  "judge_dream",
	"POST /api/plugins/dream/cards/{id}/variations":            "dream_variations",
	"POST /api/plugins/dream/inbox/clear":                      "judge_dream",
	"POST /api/plugins/dream/inbox/suggest":                    "judge_dream",
	"PUT /api/plugins/dream/inbox/{id}/decision":               "judge_dream",
	"DELETE /api/plugins/dream/inbox/{id}/decision":            "judge_dream",
	"PUT /api/plugins/dream/settings":                          "judge_dream",
	"POST /api/plugins/dream/pause":                            "judge_dream",
	"POST /api/plugins/dream/resume":                           "judge_dream",
	"POST /api/plugins/dream/failed/withdraw":                  "judge_dream",
	"POST /api/plugins/dream/discarded/{id}/accept":            "judge_dream",
	"DELETE /api/plugins/dream/discarded":                      "delete_discards",
	"POST /api/plugins/dream/projects":                         "edit_project",
	"PUT /api/plugins/dream/projects/{id}":                     "edit_project",
	"POST /api/plugins/dream/projects/{id}/undo":               "edit_project",
	"DELETE /api/plugins/dream/projects/{id}":                  "delete_project",
	"POST /api/plugins/dream/projects/{id}/sources":            "edit_project",
	"DELETE /api/plugins/dream/projects/{id}/sources/{source}": "edit_project",
	"PUT /api/plugins/dream/chats/{chat}":                      "no: a Chat conversation's own project link, set from its header",
	"DELETE /api/plugins/dream/chats/{chat}":                   "no: a Chat conversation's own project link, set from its header",
	"POST /api/plugins/dream/accounts/{id}/pause":              "judge_dream",
	"POST /api/plugins/dream/accounts/{id}/resume":             "judge_dream",

	"POST /api/library/files":                           "library_files",
	"POST /api/library/install":                         "install",
	"DELETE /api/library/files/{directory}/{name...}":   "library_files",
	"PATCH /api/library/files/{directory}/{name...}":    "library_files",
	"PUT /api/library/files/{directory}/{name...}":      "no: streams a model file from the browser",
	"POST /api/library/moves":                           "library_files",
	"POST /api/library/checksums":                       "library_files",
	"DELETE /api/library/downloads/{id}":                "library_files",
	"PUT /api/library/fleet/config":                     "library_files",
	"PUT /api/library/fleet/models/{name}":              "library_files",
	"DELETE /api/library/fleet/models/{name}":           "library_files",
	"POST /api/library/radiance/reload":                 "fleet",
	"POST /api/library/radiance/models/{name}/{action}": "fleet",
	"PUT /api/library/recipes":                          "recipes",
	"DELETE /api/library/recipes":                       "delete_recipe",
	"POST /api/library/loras/activation":                "fleet",
	"DELETE /api/library/loras/activation":              "fleet",
	"PUT /api/library/items/{kind}/{id...}":             "edit_library",
	"DELETE /api/library/items/{kind}/{id...}":          "edit_library",
	"POST /api/library/merge/{kind}":                    "edit_library",
	"POST /api/library/templates/restore/{id}":          "edit_library",
	"POST /api/library/normalise":                       "edit_library",
	"POST /api/library/fill/loras/{id...}":              "edit_library",
	"POST /api/library/reviewed/{kind}/{id...}":         "edit_library",

	"POST /mcp":                                 "no: the MCP endpoint itself",
	"POST /mcp/upload":                          "upload_link",
	"POST /api/plugins/mcp/tokens":              "no: MCP tokens are credentials",
	"DELETE /api/plugins/mcp/tokens/{id}":       "no: MCP tokens are credentials",
	"POST /api/plugins/mcp/tokens/{id}/rotate":  "no: MCP tokens are credentials",
	"POST /api/plugins/mcp/servers":             "no: an outside MCP server's address and credentials for Chat (#4555)",
	"PUT /api/plugins/mcp/servers/{id}":         "no: an outside MCP server's address and credentials for Chat (#4555)",
	"DELETE /api/plugins/mcp/servers/{id}":      "no: an outside MCP server's address and credentials for Chat (#4555)",
	"PUT /api/plugins/mcp/servers/{id}/default": "no: which outside MCP servers a new chat in Studio starts with, part of their setup (#4555)",
	"PUT /api/plugins/mcp/servers/{id}/shared":  "no: an administrator offering their outside MCP server, with its credentials, to everyone's chats (#4555)",
	"PUT /api/plugins/mcp/servers/{id}/tools":   "no: which of an outside MCP server's tools Chat may call, beside its credentials (#4555)",

	"POST /api/plugins/push/seen":                 "no: clears the app badge, the device's own state",
	"POST /api/plugins/push/subscriptions":        "no: a device's push subscription",
	"DELETE /api/plugins/push/subscriptions/{id}": "no: a device's push subscription",
	"PUT /api/plugins/push/preferences":           "notifications",

	"PUT /api/plugins/reddit/feeds":                    "reddit_save",
	"PUT /api/plugins/reddit/bookmarks/{kind}/{id}":    "reddit_save",
	"DELETE /api/plugins/reddit/bookmarks/{kind}/{id}": "reddit_save",
	"PUT /api/plugins/reddit/hides/{kind}/{key}":       "reddit_save",
	"DELETE /api/plugins/reddit/hides/{kind}/{key}":    "reddit_save",
	"PUT /api/plugins/reddit/collections/{name}":       "reddit_save",
	"DELETE /api/plugins/reddit/collections/{name}":    "reddit_save",
	"POST /api/plugins/reddit/posts/{id}/import":       "reddit_save",

	"POST /api/plugins/shares/chats/{chat}":         "share",
	"DELETE /api/plugins/shares/chats/{chat}":       "shared_links",
	"DELETE /api/plugins/shares/links":              "shared_links",
	"DELETE /api/plugins/shares/links/{link}":       "shared_links",
	"POST /api/plugins/shares/media/{id}":           "share",
	"DELETE /api/plugins/shares/media/{id}/{share}": "shared_links",

	"POST /api/plugins/storyboard/storyboards":                     "storyboard",
	"PATCH /api/plugins/storyboard/storyboards/{id}":               "storyboard",
	"DELETE /api/plugins/storyboard/storyboards/{id}":              "delete_storyboard",
	"POST /api/plugins/storyboard/storyboards/{id}/write":          "storyboard",
	"PUT /api/plugins/storyboard/storyboards/{id}/order":           "storyboard",
	"POST /api/plugins/storyboard/storyboards/{id}/stills":         "storyboard",
	"PUT /api/plugins/storyboard/storyboards/{id}/approval":        "storyboard",
	"POST /api/plugins/storyboard/storyboards/{id}/video":          "storyboard",
	"POST /api/plugins/storyboard/storyboards/{id}/shots":          "storyboard",
	"PATCH /api/plugins/storyboard/storyboards/{id}/shots/{shot}":  "storyboard",
	"DELETE /api/plugins/storyboard/storyboards/{id}/shots/{shot}": "delete_storyboard",

	"POST /api/plugins/taste/refresh":                "refresh_taste",
	"POST /api/plugins/taste/prompts":                "no: the composer's prompt ideas; Chat and MCP results follow taste only when asked, so a client writes its own from the taste tool",
	"PATCH /api/plugins/taste/profile":               "edit_taste",
	"DELETE /api/plugins/taste/profile":              "reset_taste",
	"POST /api/plugins/taste/reset":                  "reset_taste",
	"DELETE /api/plugins/taste/asks/{id}":            "reset_taste",
	"PUT /api/plugins/taste/suggestions/{id}":        "tidy_taste",
	"DELETE /api/plugins/taste/suggestions/{id}":     "tidy_taste",
	"POST /api/plugins/taste/notes":                  "edit_taste",
	"PATCH /api/plugins/taste/notes/{id}":            "edit_taste",
	"DELETE /api/plugins/taste/notes/{id}":           "edit_taste",
	"POST /api/plugins/taste/accounts/{id}/reset":    "reset_taste",
	"PATCH /api/plugins/taste/accounts/{id}/profile": "edit_taste",
}

// toolsOf is a plugin that adds nothing and keeps hold of every tool Studio registers.
type toolsOf struct{ registered map[string]plugin.Tool }

func (p *toolsOf) Configure(s plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	p.registered = s.Tools
	return plugin.Contribution{}, nil
}

// everyTool starts a Studio with every plugin, and answers with them all by name.
func everyTool(t *testing.T) (apitest.Fixture, map[string]plugin.Tool) {
	t.Helper()
	return everyToolOn(t, radiancefake.New())
}

// everyToolOn is everyTool with radiance standing in for Radiance and every other server a plugin asks.
func everyToolOn(t *testing.T, radiance http.Handler, options ...func(*plugin.Services)) (apitest.Fixture, map[string]plugin.Tool) {
	t.Helper()
	var tools toolsOf
	upstream := httptest.NewServer(radiance)
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "chat": chat.Plugin{}, "compare": compare.Plugin{}, "dream": dream.Plugin{},
			"taste": taste.Plugin{}, "shares": shares.Plugin{}, "storyboard": storyboard.Plugin{}, "push": push.Plugin{}, "civitai": civitai.Plugin{}, "reddit": reddit.Plugin{}, "cloud": cloud.Plugin{}, "tools": &tools,
			"library": library.Plugin{AdapterPaths: map[string]string{radiancefake.Adapter: "/worker/adapters/fixture.safetensors"}}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"chat": {Enabled: true}, "compare": {Enabled: true}, "taste": {Enabled: true}, "shares": {Enabled: true}, "storyboard": {Enabled: true}, "push": {Enabled: true},
			"dream":   {Enabled: true},
			"tools":   {Enabled: true},
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"cloud":   {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
			"reddit":  {Enabled: true, Settings: map[string]any{"redlib-url": upstream.URL}}},
		append([]func(*plugin.Services){func(s *plugin.Services) {
			s.DataDir, s.Agent = t.TempDir(), agent.NewClient(upstream.URL, "fixture-key")
			s.Admin.Benchmarks = func(context.Context, accounts.Account, plugin.BenchmarkQuery) (any, error) { return nil, nil }
		}}, options...)...)
	return f, tools.registered
}

// mcpHeaders are what a client of the account's own sends to MCP.
func mcpHeaders(t *testing.T, f apitest.Fixture) map[string]string {
	t.Helper()
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	return map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
}

// Every route that changes something has a Chat or MCP tool that does the same, or a stated reason
// it has none, so a new feature can't miss them.
func TestEveryChangeHasATool(t *testing.T) {
	t.Parallel()
	contract, err := os.ReadFile("../../frontend/src/api/types.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	routes := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^  "((?:POST|PUT|PATCH|DELETE) [^"]+)"`).FindAllSubmatch(contract, -1) {
		routes[string(m[1])] = true
	}
	for route := range routes {
		if reach[route] == "" {
			t.Errorf("%s changes something: name the tool that does it in reach, or why none does", route)
		}
	}

	f, _ := everyTool(t)
	list := apitest.ReadJSON[struct {
		Result struct{ Tools []struct{ Name string } }
	}](t, apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, mcpHeaders(t, f), 200))
	tools := map[string]bool{}
	for _, tool := range list.Result.Tools {
		tools[tool.Name] = true
	}
	for route, by := range reach {
		switch {
		case !routes[route]:
			t.Errorf("reach names %s, which Studio no longer serves", route)
		case strings.HasPrefix(by, "no: "):
		case !tools[by]:
			t.Errorf("reach names the tool %s for %s, which MCP doesn't offer", by, route)
		}
	}
}
