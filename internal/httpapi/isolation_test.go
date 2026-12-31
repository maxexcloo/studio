package httpapi_test

import (
	"bytes"
	"cmp"
	"database/sql"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// theirs are the things an account has by an ID in the address, by what the route's address starts with, as
// the fixture has them for another account. The rest of an address is filled in by within.
var theirs = map[string]string{
	"/api/assistant/next-steps/{id}":                "/api/assistant/next-steps/1",
	"/api/assistant/recreate/{id}":                  "/api/assistant/recreate/1",
	"/api/characters/{id}":                          "/api/characters/1",
	"/api/gallery/collections/{collection}":         "/api/gallery/collections/theirs",
	"/api/gallery/views/{view}":                     "/api/gallery/views/theirs",
	"/api/jobs/{id}":                                "/api/jobs/11",
	"/api/media/{id}":                               "/api/media/1",
	"/api/plugins/chat/conversations/{id}":          "/api/plugins/chat/conversations/theirs",
	"/api/plugins/chat/files/{fileId}":              "/api/plugins/chat/files/1",
	"/api/plugins/civitai/lists/{id}":               "/api/plugins/civitai/lists/1",
	"/api/plugins/civitai/runs/{id}":                "/api/plugins/civitai/runs/1",
	"/api/plugins/compare/comparisons/{id}/restore": "/api/plugins/compare/comparisons/3/restore",
	"/api/plugins/compare/comparisons/{id}":         "/api/plugins/compare/comparisons/1",
	"/api/plugins/dream/cards/{id}":                 "/api/plugins/dream/cards/1",
	"/api/plugins/dream/chats/{chat}":               "/api/plugins/dream/chats/theirs",
	"/api/plugins/dream/discarded/{id}":             "/api/plugins/dream/discarded/1",
	"/api/plugins/dream/inbox/{id}":                 "/api/plugins/dream/inbox/1",
	"/api/plugins/dream/projects/{id}":              "/api/plugins/dream/projects/1",
	"/api/plugins/mcp/servers/{id}":                 "/api/plugins/mcp/servers/theirs",
	"/api/plugins/mcp/tokens/{id}":                  "/api/plugins/mcp/tokens/theirs",
	"/api/plugins/push/subscriptions/{id}":          "/api/plugins/push/subscriptions/00000000-0000-4000-8000-000000000001",
	"/api/plugins/shares/chats/{chat}":              "/api/plugins/shares/chats/theirs",
	"/api/plugins/shares/links/{link}":              "/api/plugins/shares/links/link",
	"/api/plugins/shares/media/{id}":                "/api/plugins/shares/media/1",
	"/api/plugins/storyboard/storyboards/{id}":      "/api/plugins/storyboard/storyboards/1",
	"/api/plugins/taste/asks/{id}":                  "/api/plugins/taste/asks/1",
	"/api/plugins/taste/notes/{id}":                 "/api/plugins/taste/notes/1",
	"/api/plugins/taste/suggestions/{id}":           "/api/plugins/taste/suggestions/1",
	"/api/prompts/{id}":                             "/api/prompts/1",
	"/api/queue/groups/{group}":                     "/api/queue/groups/11",
	"/api/sessions/{id}":                            "/api/sessions/theirs",
	"/api/sets/{set}":                               "/api/sets/1",
}

// named are the things an account keeps by a name others may use too, such as a post it hid: another's by
// that name stay as they are, whatever the route answers.
var named = map[string]string{
	"/api/plugins/civitai/hides/{kind}/{key}":   "/api/plugins/civitai/hides/creator/theirs",
	"/api/plugins/civitai/places/{kind}/{key}":  "/api/plugins/civitai/places/creator/theirs",
	"/api/plugins/reddit/bookmarks/{kind}/{id}": "/api/plugins/reddit/bookmarks/post/theirs",
	"/api/plugins/reddit/collections/{name}":    "/api/plugins/reddit/collections/theirs",
	"/api/plugins/reddit/hides/{kind}/{key}":    "/api/plugins/reddit/hides/user/theirs",
}

// everyones are the addresses that name nobody's thing: Library's records, Civitai's and Reddit's.
var everyones = []string{
	"/api/library/duplicates/{kind}", "/api/library/export/{kind}", "/api/library/items/{kind}", "/api/library/templates/{kind}", "/api/library/versions/{kind}",
	"/api/plugins/civitai/creators/{username}", "/api/plugins/civitai/media/{id}", "/api/plugins/civitai/models/{id}",
	"/api/plugins/reddit/file/{path...}", "/api/plugins/reddit/posts/{id}", "/api/plugins/reddit/subreddits/{name}", "/api/plugins/reddit/users/{name}",
}

// notRefused are the routes that answer without a 404 though the thing is another's, having done nothing to
// it, with why.
var notRefused = map[string]string{
	"DELETE /api/plugins/civitai/lists/{id}":        "a list that is gone is as good as deleted",
	"DELETE /api/plugins/civitai/runs/{id}":         "answers the runs left, which are none",
	"DELETE /api/plugins/dream/chats/{chat}":        "a chat attached to nothing is as good as detached",
	"DELETE /api/plugins/push/subscriptions/{id}":   "a device not subscribed is as good as unsubscribed",
	"DELETE /api/queue/groups/{group}/failed":       "clears the account's own jobs in the group, which are none",
	"GET /api/media/{id}/derived":                   "a list, as empty for an item that doesn't exist",
	"POST /api/queue/groups/{group}/cancel":         "stops the account's own jobs in the group, which are none",
	"POST /api/queue/groups/{group}/cancel-waiting": "stops the account's own jobs in the group, which are none",
	"POST /api/queue/groups/{group}/retry-failed":   "retries the account's own jobs in the group, which are none",
	"POST /api/queue/groups/{group}/retry-held":     "refused as nothing of the account's own in the group is held",
	"PUT /api/gallery/collections/{collection}":     "an ID is the account's own, so this makes one of its own",
	"PUT /api/gallery/views/{view}":                 "an ID is the account's own, so this makes one of its own",
	"PUT /api/queue/groups/{group}/speed":           "changes the account's own jobs in the group, which are none",
}

var within = strings.NewReplacer("{messageId}", "1", "{callId}", "call", "{share}", "theirs", "{index}", "0", "{position}", "1", "{source}", "1", "{shot}", "1")

// itemBodies are valid bodies for the per-item routes that need one, so only the account can refuse them.
var itemBodies = map[string]string{
	"PATCH /api/media/{id}":                                                  `{"title":"Taken"}`,
	"PATCH /api/media/{id}/marks":                                            `{"review":"reviewed"}`,
	"POST /api/media/{id}/frames":                                            `{"at":0}`,
	"POST /api/media/{id}/report":                                            `{"issue":"hands"}`,
	"POST /api/media/{id}/video-edit":                                        `{"edit":"reverse"}`,
	"PUT /api/media/{id}/upscale":                                            `{"upscaleId":null}`,
	"PUT /api/media/{id}/verdict":                                            `{"verdict":"star"}`,
	"PUT /api/plugins/chat/conversations/{id}":                               `{"title":"Taken"}`,
	"PUT /api/plugins/chat/conversations/{id}/draft":                         `{"unsent":"Taken"}`,
	"PUT /api/plugins/chat/conversations/{id}/read":                          `{"at":1,"message":1}`,
	"POST /api/plugins/chat/conversations/{id}/fork":                         `{"messageId":1}`,
	"POST /api/plugins/chat/conversations/{id}/messages":                     `{"content":"Hello"}`,
	"PUT /api/plugins/chat/conversations/{id}/messages/{messageId}":          `{"content":"Hello"}`,
	"POST /api/plugins/chat/conversations/{id}/calls/{callId}/run":           `{}`,
	"POST /api/plugins/chat/conversations/{id}/calls/{callId}/allow":         `{}`,
	"POST /api/plugins/chat/conversations/{id}/regenerate":                   `{}`,
	"POST /api/plugins/chat/conversations/{id}/messages/{messageId}/version": `{}`,
	"POST /api/plugins/shares/media/{id}":                                    `{}`,
	"DELETE /api/gallery/collections/{collection}/media":                     `{"ids":[1]}`,
	"POST /api/gallery/collections/{collection}/media":                       `{"ids":[1]}`,
	"PUT /api/gallery/collections/{collection}":                              `{"name":"Taken"}`,
	"PUT /api/gallery/views/{view}":                                          `{"name":"Taken","filters":{}}`,
	"PUT /api/characters/{id}":                                               `{"name":"Taken","appearance":"short"}`,
	"PATCH /api/prompts/{id}":                                                `{"pinned":true}`,
	"POST /api/queue/groups/{group}/retry-held":                              `{"switch":true}`,
	"PUT /api/queue/groups/{group}/speed":                                    `{"speed":"full-speed"}`,
	"PUT /api/sets/{set}":                                                    `{"title":"Taken"}`,
	"PATCH /api/plugins/compare/comparisons/{id}":                            `{"title":"Taken"}`,
	"POST /api/plugins/compare/comparisons/{id}/continue":                    `{"models":["fixture-image"]}`,
	"POST /api/plugins/compare/comparisons/{id}/variants":                    `{"variants":[{"label":"Taken","kind":"image","model":"fixture-image","settings":{"prompt":"Taken"}}]}`,
	"PUT /api/plugins/compare/comparisons/{id}/winner":                       `{"mediaId":1}`,
	"PUT /api/plugins/civitai/lists/{id}":                                    `{"name":"Taken"}`,
	"PATCH /api/plugins/storyboard/storyboards/{id}":                         `{"title":"Taken"}`,
	"PATCH /api/plugins/storyboard/storyboards/{id}/shots/{shot}":            `{"prompt":"Taken"}`,
	"POST /api/plugins/storyboard/storyboards/{id}/shots":                    `{"shots":[{"prompt":"Taken","seconds":5}]}`,
	"POST /api/plugins/storyboard/storyboards/{id}/stills":                   `{"shots":[1]}`,
	"POST /api/plugins/storyboard/storyboards/{id}/video":                    `{"shots":[1]}`,
	"POST /api/plugins/storyboard/storyboards/{id}/write":                    `{"count":1}`,
	"PUT /api/plugins/storyboard/storyboards/{id}/approval":                  `{"stills":[1]}`,
	"PUT /api/plugins/storyboard/storyboards/{id}/order":                     `{"shots":[1]}`,
	"POST /api/plugins/dream/cards/{id}/more":                                `{"mediaId":1}`,
	"POST /api/plugins/dream/cards/{id}/variations":                          `{"count":1,"mediaId":1}`,
	"PUT /api/plugins/dream/cards/{id}/verdict":                              `{"action":"like"}`,
	"PUT /api/plugins/dream/chats/{chat}":                                    `{"projectId":2}`,
	"PUT /api/plugins/dream/inbox/{id}/decision":                             `{"action":"dismiss"}`,
	"PUT /api/plugins/dream/projects/{id}":                                   `{"name":"Taken","brief":{"description":"Taken"},"constraints":{},"enabled":true,"version":1}`,
	"POST /api/plugins/dream/projects/{id}/sources":                          `{"kind":"image","site":"gallery","media":[2]}`,
	"PUT /api/plugins/mcp/servers/{id}":                                      `{"name":"Taken","address":"https://127.0.0.1:1"}`,
	"PUT /api/plugins/mcp/servers/{id}/default":                              `{"default":true}`,
	"PUT /api/plugins/mcp/servers/{id}/tools":                                `{"tools":{}}`,
	"PATCH /api/plugins/taste/notes/{id}":                                    `{"text":"Taken"}`,
	"PUT /api/plugins/taste/suggestions/{id}":                                `{"action":"accept"}`,
}

// Another account's things answer as if they weren't there, on every route that names one, even to an
// administrator, and stay as they are. The routes come from the contract, so a new one fails until it is said
// whose the thing it names is.
func TestAnotherAccountsWorkIsNotFound(t *testing.T) {
	t.Parallel()
	// found is once the things are the account's own; until then nothing of theirs is shown or sent anywhere.
	var found atomic.Bool
	radiance := radiancefake.New()
	f, _ := everyToolOn(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ := io.ReadAll(r.Body)
		if !found.Load() && (strings.Contains(string(sent), "Private") || strings.Contains(string(sent), "data:image/")) {
			t.Errorf("%s %s was sent another account's: %.300s", r.Method, r.URL.Path, sent)
		}
		r.Body = io.NopCloser(bytes.NewReader(sent))
		radiance.ServeHTTP(w, r)
	}))
	ctx := t.Context()
	other, err := f.DB.Accounts.SignIn(ctx, "owner", "Owner", false)
	if err != nil {
		t.Fatal(err)
	}
	// A token's secret is sealed with its ID, so one made here becomes theirs. Asking for the models reads them in.
	token := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).ID
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	item, err := f.Files.Ingest(ctx, "owned", media.Input{Body: io.NopCloser(strings.NewReader("fixture picture")),
		Record: items.Media{AccountID: other.ID, Kind: "image", MIME: "image/png", Prompt: "Private garden", Model: "fixture", Verdict: "neutral", Width: 1, Height: 1}})
	if err != nil || item.ID != 1 {
		t.Fatal(item.ID, err)
	}
	apitest.Exec(t, f, "INSERT INTO characters(id,account_id,name,appearance) VALUES (1,?,'Private','tall')", other.ID)
	// Nothing is made from what is theirs, which a queue refuses only while it is at work. A job that says it
	// shows their character is made without it.
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","parentId":1,"action":"edit","request":{"prompt":"Mine"}}`, nil, 404).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"Mine","references":[{"id":1,"role":"reference"}]}}`, nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"Mine","characters":[1]}}`, nil, 202).Body.Close()
	var shows string
	if err := f.DB.Read(ctx, func(tx *sql.Tx) error { return tx.QueryRowContext(ctx, "SELECT characters FROM jobs").Scan(&shows) }); err != nil || shows != "[]" {
		t.Fatalf("a job shows another account's character: %s %v", shows, err)
	}

	// Studio's own work ends first, so whatever changes after it is a request's.
	f.Stop()
	for _, query := range []string{
		"INSERT INTO gallery_collections(account_id,id,name) VALUES (?1,'theirs','Private')",
		"INSERT INTO gallery_collection_media VALUES (?1,'theirs',1)",
		"INSERT INTO gallery_views(account_id,id,name,filters) VALUES (?1,'theirs','Private','{}')",
		"INSERT INTO sets(id,account_id,origin,title,created_at) VALUES (1,?1,'composer','Private',1)",
		"INSERT INTO prompt_history(id,account_id,field,prompt,model,kind,updated_at) VALUES (1,?1,'prompt','Private','fixture','image',1)",
		`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at,group_id,prompt) VALUES (11,?1,'image','fixture-image','{"prompt":"Private"}','queued',1,1,11,'Private')`,
		`INSERT INTO jobs(id,account_id,kind,model,request,status,error,created_at,updated_at,group_id,prompt) VALUES (12,?1,'image','fixture-image','{"prompt":"Private"}','failed','Private',1,1,11,'Private')`,
		"UPDATE media SET set_id=1 WHERE ?1",
		"INSERT INTO queue_model_holds VALUES (?1,11,'fixture-image','Private')",
		"INSERT INTO sessions(token_hash,account_id,used_at,public_id) VALUES ('theirs',?1,CAST(unixepoch('now') AS INTEGER),'theirs')",
		"INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,head) VALUES ('theirs',?1,'Private','fixture-chat','idle','','',1,1)",
		`INSERT INTO chat_messages(id,conversation_id,turn,role,value,content) SELECT 1,'theirs','t','user','{"role":"user","content":"Private"}','Private' WHERE ?1`,
		"INSERT INTO chat_files(id,account_id,name,mime,data) VALUES (1,?1,'notes.txt','text/plain','Private')",
		"INSERT INTO media_shares(id,token_hash,media_id,created_at) SELECT 'theirs','media',1,1 WHERE ?1",
		"INSERT INTO media_shares(id,token_hash,media_id,created_at) SELECT 'link','link',1,1 WHERE ?1",
		"INSERT INTO shares_chats(chat_id,account_id,id,token_hash,salt,title,messages,created_at) VALUES ('theirs',?1,'theirs','chat','','Private','[]',1)",
		"INSERT INTO civitai_lists(id,account_id,name) VALUES (1,?1,'Private')",
		"INSERT INTO civitai_runs(id,account_id,media_id,kind,model,request,loras,created_at) VALUES (1,?1,0,'image','fixture-image','{}','[]',1)",
		"INSERT INTO civitai_hides(account_id,kind,key,name,hidden_at) VALUES (?1,'creator','theirs','Private',1)",
		"INSERT INTO civitai_places(account_id,kind,key,name,saved_at) VALUES (?1,'creator','theirs','Private',1)",
		"INSERT INTO reddit_bookmarks(account_id,list,kind,id,saved_at) VALUES (?1,'theirs','post','theirs',1)",
		"INSERT INTO reddit_hides(account_id,kind,key,name,hidden_at) VALUES (?1,'user','theirs','Private',1)",
		"INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (1,?1,'Private','Private',1)",
		`INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,media_id) SELECT 1,0,'Private','image','fixture-image','{"prompt":"Private"}',1 WHERE ?1`,
		`INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,job_id) SELECT 1,1,'Private','image','fixture-image','{"prompt":"Private"}',12 WHERE ?1`,
		"INSERT INTO comparisons(id,account_id,title,prompt,created_at,archived_at) VALUES (3,?1,'Private','Private',1,1)",
		"INSERT INTO storyboards(id,account_id,title,brief,created_at,updated_at) VALUES (1,?1,'Private','Private',1,1)",
		"INSERT INTO storyboard_shots(id,storyboard_id,position,prompt,camera,seconds,still) SELECT 1,1,0,'Private','',5,1 WHERE ?1",
		"INSERT INTO dream_projects(id,account_id,name,description,styles,avoid,enabled) VALUES (1,?1,'Private','Private','[]','',1)",
		"INSERT INTO dream_project_versions(project_id,version,name,description,styles,avoid,enabled) SELECT 1,1,'Private','Private','[]','',1 WHERE ?1",
		"INSERT INTO dream_project_sources(id,account_id,project_id,kind,site,title,created_at) VALUES (1,?1,1,'image','gallery','Private',1)",
		"INSERT INTO dream_chats(account_id,chat_id,project_id) VALUES (?1,'theirs',1)",
		"INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at) VALUES (1,?1,'single','image','ready','Private','Private',1)",
		"INSERT INTO dream_members(card_id,media_id) SELECT 1,1 WHERE ?1",
		"INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,decided_at,verdict) VALUES (3,?1,'single','image','decided','Private','Private',1,1,'pass')",
		"INSERT INTO dream_members(card_id,media_id,choice) SELECT 3,1,'pass' WHERE ?1",
		"INSERT INTO dream_proposals(id,account_id,body,created_at,title) VALUES (1,?1,'{}',1,'Private')",
		"INSERT INTO taste_discards(id,account_id,prompt,title,model,kind,width,height,loras,caption,tags,created_at) VALUES (1,?1,'Private','Private','fixture','image',1,1,'[]','','[]',1)",
		"INSERT INTO taste_notes(id,account_id,text,created_at) VALUES (1,?1,'Private',1)",
		"INSERT INTO taste_asks(id,account_id,kind,key,phrase,source,weight,created_at) VALUES (1,?1,'want','private','Private','chat',1,1)",
		"INSERT INTO taste_suggestions(id,account_id,kind,key,title,why,change,evidence,preview,created_at) VALUES (1,?1,'always','private','Private','Private','{}',1,1,1)",
		"INSERT INTO mcp_servers(id,account_id,name,address,created_at) VALUES ('theirs',?1,'Private','https://127.0.0.1:1',1)",
		"UPDATE mcp_tokens SET account_id=?1,label='Private'",
		"INSERT INTO push_subscriptions(account_id,device_id,label,endpoint,auth,p256dh,subscribed_at) VALUES (?1,'00000000-0000-4000-8000-000000000001','Private','https://127.0.0.1:1','','',1)",
		"INSERT INTO recipes(account_id,name,kind,model,settings) VALUES (?1,'theirs','image','Private','{}')",
	} {
		apitest.Exec(t, f, query, other.ID)
	}

	ask := func(method, path, body string) (int, string) {
		t.Helper()
		r, err := http.NewRequest(method, f.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", "application/json")
		res, err := f.Client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		answer, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		if !found.Load() && strings.Contains(string(answer), "Private") {
			t.Errorf("%s %s showed another account's: %s", method, path, answer)
		}
		return res.StatusCode, string(answer)
	}

	contract, err := os.ReadFile("../../frontend/src/api/types.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	// filled is an address with the ID of one of ids, by the longest of their addresses it starts with.
	filled := func(address string, ids map[string]string) string {
		for start := address; start != ""; start = start[:strings.LastIndex(start, "/")] {
			if path := ids[start]; path != "" {
				return path + within.Replace(strings.TrimPrefix(address, start))
			}
		}
		return ""
	}
	paths := map[string]string{}
	for _, m := range regexp.MustCompile(`(?m)^  "([A-Z]+) (/api[^"]*\{[^"]*)": \{`).FindAllStringSubmatch(string(contract), -1) {
		route := m[1] + " " + m[2]
		if slices.Contains(routesFor[administrators], route) || slices.Contains(routesFor[anyone], route) ||
			slices.ContainsFunc(everyones, func(prefix string) bool { return strings.HasPrefix(m[2], prefix) }) {
			continue
		}
		if paths[route] = filled(m[2], named); paths[route] != "" {
			continue
		}
		if paths[route] = filled(m[2], theirs); paths[route] == "" {
			t.Fatalf("%s names a thing: say in theirs, named or everyones whose it is", route)
		}
		paths[route] = strings.Replace(paths[route], "/tokens/theirs", "/tokens/"+token, 1)
		if strings.HasSuffix(route, "/frame") {
			paths[route] += "?at=0"
		}
	}
	routes := slices.Sorted(maps.Keys(paths))
	// unchanged fails unless every row but the account's is as remembered, reading them only after a write.
	var before string
	var writes int64
	written := func() (rows int64) {
		t.Helper()
		if err := f.DB.Write(ctx, func(tx *sql.Tx) error { return tx.QueryRowContext(ctx, "SELECT total_changes()").Scan(&rows) }); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	remember := func(but int64) { before, writes = rowsBut(t, f, but), written() }
	unchanged := func(but int64, by string) {
		t.Helper()
		now := written()
		if now == writes {
			return
		}
		writes = now
		if after := rowsBut(t, f, but); after != before {
			was, now := strings.Split(before, "\n"), strings.Split(after, "\n")
			gone := slices.DeleteFunc(slices.Clone(was), func(row string) bool { return slices.Contains(now, row) })
			t.Errorf("%s changed %q\nto %q", by, gone, slices.DeleteFunc(now, func(row string) bool { return slices.Contains(was, row) }))
		}
	}
	for _, role := range []string{accounts.Administrator, accounts.User} {
		apitest.Exec(t, f, "UPDATE accounts SET role=? WHERE id=1", role)
		// One made by an earlier request under the same ID would be found.
		apitest.Exec(t, f, "DELETE FROM gallery_collections WHERE account_id=1")
		apitest.Exec(t, f, "DELETE FROM gallery_views WHERE account_id=1")
		remember(1)
		for _, route := range routes {
			method, address, _ := strings.Cut(route, " ")
			// An administrator may read anyone's job, as Unfinished Items lists them.
			if role == accounts.Administrator && route == "GET /api/jobs/{id}" {
				continue
			}
			status, answer := ask(method, paths[route], itemBodies[route])
			// A user's group may leave the whole part out, which is refused first.
			if status != 404 && !(role == accounts.User && status == 403) && notRefused[route] == "" && filled(address, named) == "" {
				t.Errorf("%s answered %s %d: %s", route, role, status, answer)
			}
			unchanged(1, route+" asked by "+role)
		}
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='administrator' WHERE id=1")

	// Nor can they be put to work through a thing of one's own.
	for id := range int64(2) {
		mine, err := f.Files.Ingest(ctx, fmt.Sprint("mine-", id), media.Input{Body: io.NopCloser(strings.NewReader("my picture")),
			Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png", Prompt: "Mine", Model: "fixture", Verdict: "neutral", Width: 1, Height: 1}})
		if err != nil || mine.ID != 2+id {
			t.Fatal(mine.ID, err)
		}
	}
	for _, query := range []string{
		"INSERT INTO characters(id,account_id,name,appearance) VALUES (2,1,'Mine','tall')",
		"INSERT INTO gallery_collections(account_id,id,name) VALUES (1,'mine','Mine')",
		"INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('mine',1,'Mine','fixture-chat','idle','','',1)",
		"INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (2,1,'Mine','Mine',1)",
		"INSERT INTO dream_projects(id,account_id,name,description,styles,avoid,enabled) VALUES (2,1,'Mine','Mine','[]','',1)",
		"INSERT INTO storyboards(id,account_id,title,brief,created_at,updated_at) VALUES (2,1,'Mine','Mine',1,1)",
	} {
		apitest.Exec(t, f, query)
	}
	remember(0)
	type through struct{ method, path, body string }
	put := []through{
		{"DELETE", "/api/library/recipes?name=theirs", ""},
		{"POST", "/api/assistant/animate", `{"generationModel":"fixture-video","ids":[1]}`},
		{"POST", "/api/assistant/animate/prompts", `{"generationModel":"fixture-video","ids":[1]}`},
		{"POST", "/api/assistant/edit", `{"id":1,"change":"Mine"}`},
		{"POST", "/api/assistant/inspect", `{"mediaId":1}`},
		{"POST", "/api/assistant/moodboard", `{"ids":[1,2,3]}`},
		{"POST", "/api/assistant/more", `{"id":1,"model":"fixture-chat"}`},
		{"PUT", "/api/characters/2", `{"name":"Mine","appearance":"tall","face":1}`},
		{"POST", "/api/gallery/collections/mine/media", `{"ids":[1]}`},
		{"POST", "/api/media/join", `{"ids":[1,1]}`},
		{"POST", "/api/plugins/chat/conversations", `{"id":"ABCDEFGHIJKLMNOPQRSTUVWXYZ","model":"fixture-chat","characters":[1]}`},
		{"POST", "/api/plugins/chat/conversations/mine/messages", `{"content":"Read this","files":[1]}`},
		{"POST", "/api/plugins/civitai/bookmarks", `{"add":1,"items":[{"kind":"model","id":5}]}`},
		{"POST", "/api/plugins/compare/comparisons", `{"prompt":"Mine","mediaIds":[1,2]}`},
		{"PUT", "/api/plugins/dream/chats/mine", `{"projectId":1}`},
		{"POST", "/api/plugins/dream/projects/2/sources", `{"kind":"image","site":"gallery","media":[1]}`},
		{"POST", "/api/plugins/storyboard/storyboards", `{"title":"Mine","characters":[1]}`},
		{"PATCH", "/api/plugins/storyboard/storyboards/2", `{"characters":[1]}`},
		{"PATCH", "/api/queue/position", `{"ids":[11],"position":0}`},
		{"POST", "/api/reference-assets/from-gallery", `{"mediaId":1}`},
	}
	refused := map[through]string{}
	for _, r := range put {
		status, answer := ask(r.method, r.path, r.body)
		if refused[r] = answer; status < 400 || status >= 500 {
			t.Errorf("%s %s answered %d: %s", r.method, r.path, status, answer)
		}
		unchanged(0, r.method+" "+r.path)
	}
	// Nor reached by the ID of something of one's own that it isn't part of, whoever owns it.
	for _, r := range []through{
		{"PUT", "/api/media/2/upscale", `{"upscaleId":1}`},
		{"DELETE", "/api/plugins/chat/conversations/mine/messages/1", ""},
		{"PUT", "/api/plugins/compare/comparisons/2/winner", `{"mediaId":1}`},
		{"DELETE", "/api/plugins/dream/projects/2/sources/1", ""},
		{"DELETE", "/api/plugins/shares/media/2/theirs", ""},
		{"PATCH", "/api/plugins/storyboard/storyboards/2/shots/1", `{"prompt":"Taken"}`},
	} {
		if status, answer := ask(r.method, r.path, r.body); status < 400 || status >= 500 {
			t.Errorf("%s %s answered %d: %s", r.method, r.path, status, answer)
		}
		unchanged(0, r.method+" "+r.path)
	}
	// These answer, having left what is theirs out: a writer is sent none of it, and a bulk action names each
	// item asked for with what went wrong, where one that is gone is as good as deleted.
	for _, r := range []through{
		{"POST", "/api/assistant", `{"action":"rewrite","model":"fixture-chat","prompt":"Mine","sourceId":1}`},
		{"POST", "/api/assistant", `{"action":"rewrite","model":"fixture-chat","prompt":"Mine","referenceIds":[1]}`},
		{"POST", "/api/media/bulk", `{"action":"delete","ids":[1]}`},
		{"POST", "/api/media/bulk", `{"action":"star","ids":[1]}`},
		{"POST", "/api/plugins/taste/prompts", `{"model":"fixture-chat","referenceIds":[1]}`},
	} {
		ask(r.method, r.path, r.body)
		unchanged(0, r.method+" "+r.path)
	}

	// Their own, the same requests find them. Deleting comes last, and what is within a thing before it.
	apitest.Exec(t, f, "DELETE FROM gallery_collections WHERE account_id=1 AND id='theirs'")
	apitest.Exec(t, f, "DELETE FROM gallery_views WHERE account_id=1")
	if err := f.DB.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "PRAGMA defer_foreign_keys=ON"); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT t.name FROM pragma_table_list t, pragma_table_info(t.name) c WHERE t.schema='main' AND t.type='table' AND c.name='account_id'`)
		if err != nil {
			return err
		}
		tables, err := database.Collect(rows, func(rows *sql.Rows) (name string, err error) { return name, rows.Scan(&name) })
		if err != nil {
			return err
		}
		for _, table := range tables {
			if _, err := tx.ExecContext(ctx, fmt.Sprintf("UPDATE OR IGNORE %q SET account_id=1 WHERE account_id=?", table), other.ID); err != nil {
				return fmt.Errorf("%s: %w", table, err)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	found.Store(true)
	for _, r := range put {
		if status, answer := ask(r.method, r.path, r.body); status == 404 || answer == refused[r] {
			t.Errorf("%s %s answered its owner %d as before: %s", r.method, r.path, status, answer)
		}
	}
	slices.SortStableFunc(routes, func(a, b string) int {
		deletes := func(route string) int { return strings.Count(route, "DELETE ") }
		return cmp.Or(deletes(a)-deletes(b), deletes(a)*(len(b)-len(a)))
	})
	for _, route := range routes {
		// A preview is kept only while its job runs: TestImageWorkflowAndDelete asks for one.
		if strings.Contains(route, "/previews/") {
			continue
		}
		method, _, _ := strings.Cut(route, " ")
		if status, answer := ask(method, paths[route], itemBodies[route]); status == 404 {
			t.Errorf("%s answered its owner %d: %s", route, status, answer)
		}
	}
}

// rowsBut are every row but the account's.
func rowsBut(t *testing.T, f apitest.Fixture, account int64) string {
	t.Helper()
	var out strings.Builder
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), `SELECT t.name,EXISTS(SELECT 1 FROM pragma_table_info(t.name) WHERE name='account_id')
			FROM pragma_table_list t WHERE t.schema='main' AND t.type='table' AND t.name NOT LIKE 'sqlite_%' ORDER BY t.name`)
		if err != nil {
			return err
		}
		type table struct {
			name  string
			owned bool
		}
		tables, err := database.Collect(rows, func(rows *sql.Rows) (v table, err error) { return v, rows.Scan(&v.name, &v.owned) })
		if err != nil {
			return err
		}
		for _, table := range tables {
			query := fmt.Sprintf("SELECT * FROM %q", table.name)
			if table.owned {
				query += fmt.Sprint(" WHERE account_id<>", account)
			}
			if rows, err = tx.QueryContext(t.Context(), query); err != nil {
				return err
			}
			columns, err := rows.Columns()
			if err != nil {
				return err
			}
			lines, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
				values, into := make([]any, len(columns)), make([]any, len(columns))
				for i := range values {
					into[i] = &values[i]
				}
				err := rows.Scan(into...)
				return fmt.Sprintln(table.name, values), err
			})
			if err != nil {
				return err
			}
			out.WriteString(strings.Join(lines, ""))
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return out.String()
}
