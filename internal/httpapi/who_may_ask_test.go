package httpapi_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Who may ask a route or call a tool.
const (
	anyone         = "anyone"
	signedIn       = "signed in"
	administrators = "administrators"
)

// Who asks, and what they are refused as; an answer that is no refusal is served, whatever it says.
const (
	nobody          = "nobody"
	user            = "a user"
	administrator   = "an administrator"
	anotherPage     = "a page of another account's"
	anotherOrigin   = "another origin"
	anotherSite     = "another site's page, whose browser names no origin"
	siblingSite     = "a page of a site beside Studio's, whose browser names no origin"
	anotherComputer = "another computer"
	served          = "one it serves"
	broken          = "no one, being broken"
)

// routesFor are Studio's routes by who may ask them, by address. What a caller is then shown may still differ:
// an item must be their own, a group may not grant a feature, and an administrator sees more. The routes
// for anyone sign in no one, yet /mcp and its files take a token of the account's own, and /share/{token}
// and /api/shares the link someone was sent: their packages' own tests hold those.
var routesFor = map[string][]string{
	anyone: {
		"GET /",
		"GET /api/auth/callback",
		"GET /api/auth/login",
		"POST /api/auth/logout",
		"GET /api/auth/return",
		"GET /api/ping",
		"GET /api/ready",
		"GET /api/shares/{token}/chat",
		"GET /api/shares/{token}/{part}",
		"GET /api/shares/{token}/{part}/{media}",
		"GET /api/sign-in",
		"POST /api/sign-in",
		"POST /api/sign-in/set-up",
		"POST /mcp",
		"GET /mcp/export",
		"GET /mcp/library",
		"GET /mcp/media/{id}/{kind}",
		"GET /mcp/upload",
		"POST /mcp/upload",
		"POST /share",
		"GET /share/{token}",
	},
	signedIn: {
		"POST /api/assistant",
		"POST /api/assistant/animate",
		"POST /api/assistant/animate/prompts",
		"POST /api/assistant/edit",
		"POST /api/assistant/inspect",
		"GET /api/assistant/models",
		"POST /api/assistant/moodboard",
		"POST /api/assistant/more",
		"GET /api/assistant/next-steps/{id}",
		"GET /api/assistant/recreate/{id}",
		"POST /api/assistant/trail-step",
		"GET /api/audio/voices",
		"GET /api/characters",
		"POST /api/characters",
		"POST /api/characters/pictures",
		"DELETE /api/characters/{id}",
		"PUT /api/characters/{id}",
		"GET /api/diagnostics",
		"POST /api/estimate",
		"GET /api/events",
		"GET /api/gallery/collections",
		"POST /api/gallery/collections",
		"GET /api/gallery/collections/holding",
		"DELETE /api/gallery/collections/{collection}",
		"PUT /api/gallery/collections/{collection}",
		"DELETE /api/gallery/collections/{collection}/media",
		"POST /api/gallery/collections/{collection}/media",
		"GET /api/gallery/counts",
		"GET /api/gallery/export",
		"GET /api/gallery/filters",
		"GET /api/gallery/tags",
		"GET /api/gallery/timeline",
		"GET /api/gallery/views",
		"POST /api/gallery/views",
		"DELETE /api/gallery/views/{view}",
		"PUT /api/gallery/views/{view}",
		"GET /api/jobs",
		"POST /api/jobs",
		"POST /api/jobs/check",
		"DELETE /api/jobs/{id}",
		"GET /api/jobs/{id}",
		"GET /api/jobs/{id}/history",
		"POST /api/jobs/{id}/local",
		"GET /api/jobs/{id}/previews/{index}",
		"POST /api/jobs/{id}/retry",
		"GET /api/jobs/{id}/settings",
		"POST /api/jobs/{id}/smaller",
		"GET /api/library/duplicates/{kind}",
		"GET /api/library/export/{kind}",
		"GET /api/library/items/{kind}",
		"GET /api/library/items/{kind}/{id...}",
		"GET /api/library/loras",
		"GET /api/library/loras/info",
		"GET /api/library/models",
		"DELETE /api/library/recipes",
		"GET /api/library/recipes",
		"PUT /api/library/recipes",
		"GET /api/library/templates/{kind}",
		"GET /api/library/versions/{kind}/{id...}",
		"GET /api/me",
		"PATCH /api/me",
		"PUT /api/me/features",
		"PUT /api/me/password",
		"PUT /api/me/username",
		"GET /api/media",
		"POST /api/media/bulk",
		"POST /api/media/import",
		"POST /api/media/import/url",
		"POST /api/media/join",
		"DELETE /api/media/{id}",
		"GET /api/media/{id}",
		"PATCH /api/media/{id}",
		"GET /api/media/{id}/derived",
		"GET /api/media/{id}/file",
		"GET /api/media/{id}/frame",
		"POST /api/media/{id}/frames",
		"GET /api/media/{id}/gif",
		"PATCH /api/media/{id}/marks",
		"POST /api/media/{id}/mask",
		"POST /api/media/{id}/report",
		"GET /api/media/{id}/thumb",
		"PUT /api/media/{id}/upscale",
		"GET /api/media/{id}/upscales",
		"DELETE /api/media/{id}/verdict",
		"PUT /api/media/{id}/verdict",
		"GET /api/media/{id}/versions",
		"POST /api/media/{id}/video-edit",
		"GET /api/media/{id}/waveform",
		"GET /api/models",
		"GET /api/models/times",
		"GET /api/plugins/chat/conversations",
		"POST /api/plugins/chat/conversations",
		"DELETE /api/plugins/chat/conversations/{id}",
		"GET /api/plugins/chat/conversations/{id}",
		"PUT /api/plugins/chat/conversations/{id}",
		"POST /api/plugins/chat/conversations/{id}/calls/{callId}/allow",
		"POST /api/plugins/chat/conversations/{id}/calls/{callId}/run",
		"PUT /api/plugins/chat/conversations/{id}/draft",
		"POST /api/plugins/chat/conversations/{id}/fork",
		"POST /api/plugins/chat/conversations/{id}/messages",
		"DELETE /api/plugins/chat/conversations/{id}/messages/{messageId}",
		"PUT /api/plugins/chat/conversations/{id}/messages/{messageId}",
		"POST /api/plugins/chat/conversations/{id}/messages/{messageId}/steer",
		"POST /api/plugins/chat/conversations/{id}/messages/{messageId}/version",
		"PUT /api/plugins/chat/conversations/{id}/read",
		"POST /api/plugins/chat/conversations/{id}/regenerate",
		"POST /api/plugins/chat/conversations/{id}/stop",
		"POST /api/plugins/chat/conversations/{id}/summary",
		"POST /api/plugins/chat/files",
		"GET /api/plugins/chat/files/{fileId}",
		"GET /api/plugins/chat/presets",
		"GET /api/plugins/chat/reads",
		"GET /api/plugins/chat/tools",
		"GET /api/plugins/civitai/bookmarks",
		"POST /api/plugins/civitai/bookmarks",
		"GET /api/plugins/civitai/comments",
		"GET /api/plugins/civitai/creators/{username}",
		"GET /api/plugins/civitai/enums",
		"GET /api/plugins/civitai/hides",
		"DELETE /api/plugins/civitai/hides/{kind}/{key}",
		"PUT /api/plugins/civitai/hides/{kind}/{key}",
		"POST /api/plugins/civitai/lists",
		"DELETE /api/plugins/civitai/lists/{id}",
		"PUT /api/plugins/civitai/lists/{id}",
		"GET /api/plugins/civitai/media",
		"POST /api/plugins/civitai/media/{id}/import",
		"GET /api/plugins/civitai/media/{id}/metadata",
		"GET /api/plugins/civitai/models",
		"GET /api/plugins/civitai/models/{id}",
		"GET /api/plugins/civitai/places",
		"DELETE /api/plugins/civitai/places/{kind}/{key}",
		"PUT /api/plugins/civitai/places/{kind}/{key}",
		"GET /api/plugins/civitai/posts",
		"POST /api/plugins/civitai/posts",
		"DELETE /api/plugins/civitai/posts/{id}",
		"POST /api/plugins/civitai/posts/{id}/publish",
		"POST /api/plugins/civitai/posts/{id}/refresh",
		"GET /api/plugins/civitai/posts/check",
		"GET /api/plugins/civitai/resources",
		"GET /api/plugins/civitai/runs",
		"DELETE /api/plugins/civitai/runs/{id}",
		"DELETE /api/plugins/civitai/sync",
		"GET /api/plugins/civitai/sync",
		"POST /api/plugins/civitai/sync",
		"PUT /api/plugins/civitai/sync",
		"GET /api/plugins/civitai/thumb",
		"GET /api/plugins/cloud/models",
		"POST /api/plugins/compare/comparisons",
		"DELETE /api/plugins/compare/comparisons/{id}",
		"GET /api/plugins/compare/comparisons/{id}",
		"PATCH /api/plugins/compare/comparisons/{id}",
		"POST /api/plugins/compare/comparisons/{id}/again",
		"POST /api/plugins/compare/comparisons/{id}/continue",
		"GET /api/plugins/compare/comparisons/{id}/recreate",
		"POST /api/plugins/compare/comparisons/{id}/restore",
		"POST /api/plugins/compare/comparisons/{id}/variants",
		"POST /api/plugins/compare/comparisons/{id}/variants/{position}/retry",
		"PUT /api/plugins/compare/comparisons/{id}/winner",
		"PUT /api/plugins/dream/allocation",
		"GET /api/plugins/dream/cards",
		"POST /api/plugins/dream/cards/{id}/more",
		"POST /api/plugins/dream/cards/{id}/variations",
		"DELETE /api/plugins/dream/cards/{id}/verdict",
		"PUT /api/plugins/dream/cards/{id}/verdict",
		"GET /api/plugins/dream/chats",
		"DELETE /api/plugins/dream/chats/{chat}",
		"PUT /api/plugins/dream/chats/{chat}",
		"GET /api/plugins/dream/count",
		"DELETE /api/plugins/dream/discarded",
		"POST /api/plugins/dream/discarded/{id}/accept",
		"POST /api/plugins/dream/failed/withdraw",
		"GET /api/plugins/dream/inbox",
		"POST /api/plugins/dream/inbox/clear",
		"POST /api/plugins/dream/inbox/suggest",
		"DELETE /api/plugins/dream/inbox/{id}/decision",
		"PUT /api/plugins/dream/inbox/{id}/decision",
		"GET /api/plugins/dream/like-rates",
		"GET /api/plugins/dream/morning",
		"POST /api/plugins/dream/pause",
		"GET /api/plugins/dream/projects",
		"POST /api/plugins/dream/projects",
		"DELETE /api/plugins/dream/projects/{id}",
		"GET /api/plugins/dream/projects/{id}",
		"PUT /api/plugins/dream/projects/{id}",
		"GET /api/plugins/dream/projects/{id}/changes",
		"GET /api/plugins/dream/projects/{id}/results",
		"GET /api/plugins/dream/projects/{id}/sources",
		"POST /api/plugins/dream/projects/{id}/sources",
		"DELETE /api/plugins/dream/projects/{id}/sources/{source}",
		"POST /api/plugins/dream/projects/{id}/undo",
		"POST /api/plugins/dream/reset-limit",
		"POST /api/plugins/dream/resume",
		"PUT /api/plugins/dream/settings",
		"GET /api/plugins/dream/source-rates",
		"GET /api/plugins/dream/state",
		"POST /api/plugins/dream/visit",
		"GET /api/plugins/mcp/servers",
		"POST /api/plugins/mcp/servers",
		"DELETE /api/plugins/mcp/servers/{id}",
		"PUT /api/plugins/mcp/servers/{id}",
		"PUT /api/plugins/mcp/servers/{id}/default",
		"GET /api/plugins/mcp/servers/{id}/tools",
		"PUT /api/plugins/mcp/servers/{id}/tools",
		"GET /api/plugins/mcp/tokens",
		"POST /api/plugins/mcp/tokens",
		"DELETE /api/plugins/mcp/tokens/{id}",
		"POST /api/plugins/mcp/tokens/{id}/rotate",
		"GET /api/plugins/mcp/tokens/{id}/secret",
		"GET /api/plugins/push/key",
		"GET /api/plugins/push/preferences",
		"PUT /api/plugins/push/preferences",
		"POST /api/plugins/push/seen",
		"GET /api/plugins/push/subscriptions",
		"POST /api/plugins/push/subscriptions",
		"DELETE /api/plugins/push/subscriptions/{id}",
		"GET /api/plugins/reddit/bookmarks",
		"DELETE /api/plugins/reddit/bookmarks/{kind}/{id}",
		"PUT /api/plugins/reddit/bookmarks/{kind}/{id}",
		"DELETE /api/plugins/reddit/collections/{name}",
		"PUT /api/plugins/reddit/collections/{name}",
		"GET /api/plugins/reddit/feeds",
		"PUT /api/plugins/reddit/feeds",
		"GET /api/plugins/reddit/file/{path...}",
		"GET /api/plugins/reddit/hides",
		"DELETE /api/plugins/reddit/hides/{kind}/{key}",
		"PUT /api/plugins/reddit/hides/{kind}/{key}",
		"GET /api/plugins/reddit/listing",
		"GET /api/plugins/reddit/metadata",
		"GET /api/plugins/reddit/posts/{id}",
		"POST /api/plugins/reddit/posts/{id}/import",
		"GET /api/plugins/reddit/share",
		"GET /api/plugins/reddit/site",
		"GET /api/plugins/reddit/subreddits",
		"GET /api/plugins/reddit/subreddits/{name}/status",
		"GET /api/plugins/reddit/thumb",
		"GET /api/plugins/reddit/users/{name}/comments",
		"GET /api/plugins/shares/chats",
		"DELETE /api/plugins/shares/chats/{chat}",
		"POST /api/plugins/shares/chats/{chat}",
		"DELETE /api/plugins/shares/links",
		"GET /api/plugins/shares/links",
		"DELETE /api/plugins/shares/links/{link}",
		"GET /api/plugins/shares/media/{id}",
		"POST /api/plugins/shares/media/{id}",
		"DELETE /api/plugins/shares/media/{id}/{share}",
		"GET /api/plugins/storyboard/storyboards",
		"POST /api/plugins/storyboard/storyboards",
		"DELETE /api/plugins/storyboard/storyboards/{id}",
		"GET /api/plugins/storyboard/storyboards/{id}",
		"PATCH /api/plugins/storyboard/storyboards/{id}",
		"PUT /api/plugins/storyboard/storyboards/{id}/approval",
		"PUT /api/plugins/storyboard/storyboards/{id}/order",
		"POST /api/plugins/storyboard/storyboards/{id}/shots",
		"DELETE /api/plugins/storyboard/storyboards/{id}/shots/{shot}",
		"PATCH /api/plugins/storyboard/storyboards/{id}/shots/{shot}",
		"POST /api/plugins/storyboard/storyboards/{id}/stills",
		"POST /api/plugins/storyboard/storyboards/{id}/video",
		"POST /api/plugins/storyboard/storyboards/{id}/write",
		"DELETE /api/plugins/taste/asks/{id}",
		"POST /api/plugins/taste/notes",
		"DELETE /api/plugins/taste/notes/{id}",
		"PATCH /api/plugins/taste/notes/{id}",
		"DELETE /api/plugins/taste/profile",
		"GET /api/plugins/taste/profile",
		"PATCH /api/plugins/taste/profile",
		"POST /api/plugins/taste/prompts",
		"POST /api/plugins/taste/refresh",
		"POST /api/plugins/taste/reset",
		"DELETE /api/plugins/taste/suggestions/{id}",
		"PUT /api/plugins/taste/suggestions/{id}",
		"DELETE /api/preferences",
		"GET /api/preferences",
		"PATCH /api/preferences",
		"DELETE /api/prompts",
		"GET /api/prompts",
		"POST /api/prompts",
		"DELETE /api/prompts/{id}",
		"PATCH /api/prompts/{id}",
		"GET /api/queue",
		"PUT /api/queue",
		"POST /api/queue/cancel",
		"DELETE /api/queue/failed",
		"POST /api/queue/groups/{group}/cancel",
		"POST /api/queue/groups/{group}/cancel-waiting",
		"DELETE /api/queue/groups/{group}/failed",
		"POST /api/queue/groups/{group}/pause",
		"POST /api/queue/groups/{group}/resume",
		"POST /api/queue/groups/{group}/retry-failed",
		"POST /api/queue/groups/{group}/retry-held",
		"PUT /api/queue/groups/{group}/speed",
		"PATCH /api/queue/position",
		"POST /api/queue/retry-failed",
		"POST /api/reference-assets/from-gallery",
		"POST /api/reference-assets/upload",
		"GET /api/services/status",
		"DELETE /api/sessions",
		"GET /api/sessions",
		"DELETE /api/sessions/{id}",
		"GET /api/sets",
		"PUT /api/sets/{set}",
		"GET /api/settings/deployment",
		"GET /api/settings/work",
		"GET /api/stats",
		"GET /api/upscale",
		"GET /api/usage-statistics",
		"GET /api/voices",
		"POST /api/voices",
		"POST /api/voices/starter",
		"DELETE /api/voices/{id}",
		"PUT /api/voices/{id}",
	},
	administrators: {
		"GET /admin/radiance",
		"DELETE /admin/radiance/",
		"GET /admin/radiance/",
		"POST /admin/radiance/",
		"PUT /admin/radiance/",
		"DELETE /admin/radiance/{path...}",
		"GET /admin/radiance/{path...}",
		"POST /admin/radiance/{path...}",
		"PUT /admin/radiance/{path...}",
		"GET /api/admin",
		"POST /api/admin/accounts",
		"DELETE /api/admin/accounts/{id}",
		"PATCH /api/admin/accounts/{id}",
		"DELETE /api/admin/accounts/{id}/gallery",
		"GET /api/admin/accounts/{id}/work",
		"PATCH /api/admin/accounts/{id}/work",
		"GET /api/admin/assistant",
		"GET /api/admin/benchmarks",
		"POST /api/admin/benchmarks",
		"DELETE /api/admin/benchmarks/run",
		"POST /api/admin/benchmarks/run",
		"DELETE /api/admin/benchmarks/{id}",
		"GET /api/admin/benchmarks/{id}",
		"GET /api/admin/cards",
		"GET /api/admin/connections",
		"GET /api/admin/connections/health",
		"PUT /api/admin/default-group",
		"GET /api/admin/gallery/descriptions",
		"POST /api/admin/gallery/descriptions",
		"POST /api/admin/groups",
		"DELETE /api/admin/groups/{group}",
		"PUT /api/admin/groups/{group}",
		"GET /api/admin/jobs",
		"POST /api/admin/jobs",
		"DELETE /api/admin/paused-models",
		"GET /api/admin/paused-models",
		"GET /api/admin/performance",
		"PUT /api/admin/queue",
		"PUT /api/admin/queue/dream",
		"GET /api/admin/radiance/history",
		"POST /api/admin/radiance/test",
		"POST /api/admin/restart",
		"POST /api/admin/services/{service}/pause",
		"POST /api/admin/services/{service}/resume",
		"POST /api/admin/services/{service}/stop",
		"GET /api/admin/settings",
		"PUT /api/admin/settings/{key}",
		"POST /api/admin/setup",
		"GET /api/admin/update",
		"POST /api/admin/update",
		"POST /api/admin/update/check",
		"PUT /api/admin/work",
		"GET /api/gallery/owners",
		"POST /api/library/checksums",
		"GET /api/library/downloads",
		"DELETE /api/library/downloads/{id}",
		"GET /api/library/files",
		"POST /api/library/files",
		"DELETE /api/library/files/{directory}/{name...}",
		"PATCH /api/library/files/{directory}/{name...}",
		"PUT /api/library/files/{directory}/{name...}",
		"POST /api/library/fill/loras/{id...}",
		"GET /api/library/fleet",
		"GET /api/library/fleet/config",
		"PUT /api/library/fleet/config",
		"DELETE /api/library/fleet/models/{name}",
		"PUT /api/library/fleet/models/{name}",
		"GET /api/library/fleet/suggest",
		"GET /api/library/huggingface",
		"GET /api/library/huggingface/files",
		"POST /api/library/install",
		"DELETE /api/library/items/{kind}/{id...}",
		"PUT /api/library/items/{kind}/{id...}",
		"DELETE /api/library/loras/activation",
		"POST /api/library/loras/activation",
		"GET /api/library/loras/usage",
		"POST /api/library/merge/{kind}",
		"POST /api/library/moves",
		"GET /api/library/normalise",
		"POST /api/library/normalise",
		"POST /api/library/radiance/models/{name}/{action}",
		"POST /api/library/radiance/reload",
		"POST /api/library/reviewed/{kind}/{id...}",
		"POST /api/library/templates/restore/{id}",
		"DELETE /api/plugins/chat/presets",
		"PUT /api/plugins/chat/presets",
		"POST /api/plugins/civitai/model-versions/{id}/install",
		"POST /api/plugins/civitai/runs",
		"POST /api/plugins/civitai/updates/check",
		"GET /api/plugins/cloud/embedding-models",
		"GET /api/plugins/cloud/text-credits",
		"POST /api/plugins/dream/accounts/{id}/pause",
		"POST /api/plugins/dream/accounts/{id}/resume",
		"GET /api/plugins/dream/accounts/{id}/state",
		"GET /api/plugins/dream/estimate",
		"GET /api/plugins/dream/quality",
		"PUT /api/plugins/mcp/servers/{id}/shared",
		"GET /api/plugins/taste/accounts/{id}/profile",
		"PATCH /api/plugins/taste/accounts/{id}/profile",
		"POST /api/plugins/taste/accounts/{id}/reset",
		"GET /api/settings/export",
	},
}

// unlisted are what Studio serves beside the contract's routes: the web app and Radiance's dashboard, whose
// every address goes on to Radiance with Studio's key.
var unlisted = []string{"GET /", "GET /admin/radiance",
	"DELETE /admin/radiance/", "GET /admin/radiance/", "POST /admin/radiance/", "PUT /admin/radiance/",
	"DELETE /admin/radiance/{path...}", "GET /admin/radiance/{path...}", "POST /admin/radiance/{path...}", "PUT /admin/radiance/{path...}"}

// askedWith are the values some routes need before they come to who is asking.
var askedWith = strings.NewReplacer("{kind}", "models", "{service}", "images")

// Every route is asked by every kind of caller, and refuses those it should before anything is changed or
// anyone outside Studio is asked. The routes come from the contract, so a new one fails here until routesFor
// says who may ask it, and one of an administrator's that changes something until it has something to change.
func TestWhoMayAskEachRoute(t *testing.T) {
	t.Parallel()
	f := newSomethingToChange(t)
	for _, c := range []*http.Client{f.Client, f.single.Client} {
		c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	signIn := func(name string) string {
		t.Helper()
		res := apitest.Request(t, f.Fixture, "POST", "/api/sign-in", `{"username":"`+name+`","password":"correct horse"}`, nil, 204)
		res.Body.Close()
		return res.Cookies()[0].String()
	}
	adas := signIn("ada")
	apitest.Request(t, f.Fixture, "POST", "/api/admin/accounts", `{"name":"Ben","subject":"ben","role":"user","password":"correct horse"}`, map[string]string{"Cookie": adas}, 201).Body.Close()
	headers := map[string]map[string]string{
		nobody:        nil,
		user:          {"Cookie": signIn("ben")},
		administrator: {"Cookie": adas},
		anotherPage:   {"Cookie": adas, "Studio-Account": fmt.Sprint(f.ada.ID + 1)},
		anotherOrigin: {"Cookie": adas, "Origin": "https://elsewhere.example"},
		anotherSite:   {"Cookie": adas, "Sec-Fetch-Site": "cross-site"},
		siblingSite:   {"Cookie": adas, "Sec-Fetch-Site": "same-site"},
	}
	parameter := regexp.MustCompile(`\{[^}]+\}`)
	// ask is the status a caller is answered with and what they are refused as, or served. A user is told by
	// the word administrator, as each part words its own refusal. A 404 counts as served, for most IDs here
	// are no one's, but not one for the route itself, nor a 500.
	ask := func(route, caller, path, body string) (int, string) {
		t.Helper()
		method, address, _ := strings.Cut(route, " ")
		at := f.Fixture
		if caller == anotherComputer {
			at = f.single
		}
		if path == "" {
			path = parameter.ReplaceAllString(askedWith.Replace(address), "999")
		}
		if body == "" {
			body = "{}"
		}
		r, err := http.NewRequest(method, at.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		for name, value := range headers[caller] {
			r.Header.Set(name, value)
		}
		if caller == anotherComputer {
			r.Host = "studio.example"
		}
		res, err := at.Client.Do(r)
		if err != nil {
			t.Fatalf("%s asked by %s: %v", route, caller, err)
		}
		defer res.Body.Close()
		if res.StatusCode < 400 {
			return res.StatusCode, served
		}
		answer, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		var said struct{ Code, Error string }
		_ = json.Unmarshal(answer, &said)
		refused := served
		switch {
		case res.StatusCode == 401 && said.Error == "Sign in to Studio":
			refused = nobody
		case res.StatusCode == 403 && strings.Contains(strings.ToLower(said.Error), "administrator"):
			refused = user
		case res.StatusCode == 403 && said.Error == "Request must come from Studio's origin":
			refused = anotherOrigin
		case res.StatusCode == 403 && said.Error == "Single-user Studio opens only on the computer it runs on":
			refused = anotherComputer
		case res.StatusCode == 409 && said.Code == "other-account":
			refused = anotherPage
		case res.StatusCode == 500, said.Error == "API route not found":
			refused = broken
		}
		return res.StatusCode, refused
	}

	contract, err := os.ReadFile("../../frontend/src/api/types.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	routes := slices.Clone(unlisted)
	for _, m := range regexp.MustCompile(`(?m)^  "([A-Z]+ /[^"]*)": \{`).FindAllStringSubmatch(string(contract), -1) {
		routes = append(routes, m[1])
	}
	who := listed(t, "Studio serves", routes, routesFor)

	for route := range f.asks {
		if !slices.Contains(routes, route) {
			t.Errorf("%s has something to change, which Studio no longer serves", route)
		}
	}
	refuses := func(route, caller, want string) {
		t.Helper()
		path, body := f.ask(t, route)
		before, outside := f.state(t), f.outside.Load()
		if _, got := ask(route, caller, path, body); got != want {
			t.Errorf("%s is for %s; asked by %s, it answered as to %s, not as to %s", route, who[route], caller, got, want)
		}
		if now := f.state(t); now != before {
			t.Errorf("%s changed something before it refused %s: %+v, which was %+v", route, caller, now, before)
		}
		if asked := f.outside.Load() - outside; asked != 0 {
			t.Errorf("%s asked Radiance or another server %d times before it refused %s", route, asked, caller)
		}
	}
	// settle waits until what a request set going has changed all it will, so it can't pass for the next one's change.
	settle := func() {
		t.Helper()
		last, same := f.state(t), 0
		for deadline := time.Now().Add(2 * time.Second); same < 2 && time.Now().Before(deadline); {
			time.Sleep(3 * time.Millisecond)
			now := f.state(t)
			if same++; now != last {
				last, same = now, 0
			}
		}
	}
	serves := func(route, caller string) {
		t.Helper()
		path, body := f.ask(t, route)
		before := f.state(t)
		status, got := ask(route, caller, path, body)
		if got != served {
			t.Errorf("%s is for %s; asked by %s, it answered as to %s", route, who[route], caller, got)
		}
		if who[route] != administrators || strings.HasPrefix(route, "GET ") {
			return
		}
		defer settle()
		// Radiance answers for its own dashboard.
		if status >= 400 && !strings.Contains(route, " /admin/radiance/") {
			t.Errorf("%s answered %s %d: give it something to do in newSomethingToChange", route, caller, status)
		}
		if changesNothing[route] != "" {
			return
		}
		now := f.state(t)
		// Studio restarts just after it answers.
		for deadline := time.Now().Add(2 * time.Second); route == "POST /api/admin/restart" && now == before && time.Now().Before(deadline); now = f.state(t) {
			time.Sleep(time.Millisecond)
		}
		if now == before {
			t.Errorf("%s changed nothing for %s, so a refusal after its work would not show: give it something to change in newSomethingToChange, or say in changesNothing why it has nothing", route, caller)
		}
	}
	for _, route := range routes {
		if !strings.HasPrefix(route, "GET ") {
			for _, elsewhere := range []string{anotherOrigin, anotherSite, siblingSite} {
				refuses(route, elsewhere, anotherOrigin)
			}
		}
		if route == "GET /api/ping" || route == "GET /api/ready" {
			serves(route, anotherComputer)
		} else {
			refuses(route, anotherComputer, anotherComputer)
		}
		if who[route] != anyone {
			refuses(route, nobody, nobody)
			refuses(route, anotherPage, anotherPage)
		}
		if who[route] == administrators {
			refuses(route, user, user)
		}
	}
	// Signing out ends the others' sessions and an update goes on after its answer, so they are asked last.
	last := []string{"POST /api/admin/update", "POST /api/auth/logout"}
	for _, route := range routes {
		if slices.Contains(last, route) {
			continue
		}
		if who[route] == anyone {
			serves(route, nobody)
			serves(route, anotherPage)
		}
		if who[route] != administrators {
			serves(route, user)
		}
		serves(route, administrator)
	}
	serves(last[0], administrator)
	for _, caller := range []string{nobody, user, anotherPage} {
		serves(last[1], caller)
	}
}

// listed is who each name is for, having checked that the lists hold every name once and no other.
func listed(t *testing.T, source string, names []string, lists map[string][]string) map[string]string {
	t.Helper()
	who := map[string]string{}
	for _, whom := range slices.Sorted(maps.Keys(lists)) {
		for _, name := range lists[whom] {
			if who[name] != "" {
				t.Errorf("%s is listed twice", name)
			}
			if who[name] = whom; !slices.Contains(names, name) {
				t.Errorf("%s is listed, which %s no longer", name, source)
			}
		}
	}
	for _, name := range names {
		if who[name] == "" {
			t.Errorf("%s %s: list who it is for", source, name)
		}
	}
	if t.Failed() {
		t.FailNow()
	}
	return who
}

// toolsFor are the tools Chat and MCP offer by who may call them.
var toolsFor = map[string][]string{
	signedIn: {
		"animate", "characters", "chat_presets", "civitai", "civitai_look", "civitai_post", "civitai_save", "comparisons", "control_queue", "delete_character",
		"delete_discards", "delete_media", "delete_project", "delete_recipe", "delete_storyboard", "delete_voice", "dream", "dream_variations",
		"edit", "edit_project", "edit_taste", "gallery", "generate", "handover", "ideas", "import", "inspect_image", "judge_dream",
		"library", "loras", "models", "moodboard", "more_like_this", "notifications", "preferences", "project", "queue", "rate_lora",
		"recipes", "recreate_prompt", "reddit", "reddit_look", "reddit_save", "refresh_taste", "reset_taste", "result", "reuse", "review", "rewrite_prompt",
		"search", "set_preferences", "share", "shared_links", "storyboard", "suggest_loras", "suggest_negative", "suggest_prompt",
		"taste", "tidy_taste", "upload", "upload_link", "upscale", "variants", "voices", "write_character",
	},
	administrators: {
		"accounts", "civitai_install", "delete_account", "delete_benchmark", "draft_guide", "edit_library", "fleet", "hugging_face",
		"install", "library_files", "maintenance", "set_settings", "settings", "unfinished_items",
	},
}

// Every tool is offered to those it is for: MCP lists a user none that are an administrator's, and the
// core tools' actions for every account refuse one.
func TestWhoMayCallEachTool(t *testing.T) {
	t.Parallel()
	f, tools := everyTool(t)
	who := listed(t, "Studio offers", slices.Collect(maps.Keys(tools)), toolsFor)
	offered := func() []string {
		t.Helper()
		reply := apitest.ReadJSON[struct {
			Result struct{ Tools []struct{ Name string } }
		}](t, apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, mcpHeaders(t, f), 200))
		var names []string
		for _, tool := range reply.Result.Tools {
			names = append(names, tool.Name)
		}
		return slices.Sorted(slices.Values(names))
	}
	everything := offered()
	if want := slices.Sorted(maps.Keys(tools)); !slices.Equal(everything, want) {
		t.Errorf("MCP offers an administrator %v, not %v", everything, want)
	}
	account, err := f.DB.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	account.Role = accounts.User
	for name, tool := range tools {
		if tool.Allowed(account) != (who[name] != administrators) {
			t.Errorf("%s is for %s, but a user may call it: %t", name, who[name], tool.Allowed(account))
		}
	}
	for _, action := range []string{"pause_all", "resume_all", "pause_dream", "resume_dream"} {
		if _, err := tools["control_queue"].Call(t.Context(), account, json.RawMessage(`{"action":"`+action+`"}`)); !errors.Is(err, accounts.ErrForbidden) {
			t.Errorf("control_queue %s answered a user %v", action, err)
		}
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=?", account.ID)
	if got, want := offered(), slices.Sorted(slices.Values(toolsFor[signedIn])); !slices.Equal(got, want) {
		t.Errorf("MCP offers a user %v, not %v", got, want)
	}
}
