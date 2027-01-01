package httpapi_test

import (
	"bytes"
	"cmp"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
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
	"/api/voices/{id}":                              "/api/voices/1",
	"/api/gallery/collections/{collection}":         "/api/gallery/collections/theirs",
	"/api/gallery/views/{view}":                     "/api/gallery/views/theirs",
	"/api/jobs/{id}":                                "/api/jobs/11",
	"/api/media/{id}":                               "/api/media/1",
	"/api/plugins/chat/conversations/{id}":          "/api/plugins/chat/conversations/theirs",
	"/api/plugins/chat/files/{fileId}":              "/api/plugins/chat/files/1",
	"/api/plugins/civitai/lists/{id}":               "/api/plugins/civitai/lists/1",
	"/api/plugins/civitai/posts/{id}":               "/api/plugins/civitai/posts/1",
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

// sharedServer is the one administrators' route for a thing of the account's own.
const sharedServer = "PUT /api/plugins/mcp/servers/{id}/shared"

// notRefused are the routes that answer without a 404 though the thing is another's, having done nothing to
// it, with why.
var notRefused = map[string]string{
	"DELETE /api/plugins/civitai/lists/{id}":        "a list that is gone is as good as deleted",
	"DELETE /api/plugins/civitai/runs/{id}":         "answers the runs left, which are none",
	"DELETE /api/plugins/dream/chats/{chat}":        "a chat attached to nothing is as good as detached",
	"DELETE /api/plugins/push/subscriptions/{id}":   "a device not subscribed is as good as unsubscribed",
	"DELETE /api/queue/groups/{group}/failed":       "clears the account's own jobs in the group, which are none",
	"GET /api/media/{id}/derived":                   "a list, as empty for an item that doesn't exist, though theirs has something made from it",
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
	"PUT /api/voices/{id}":                                                   `{"name":"Taken","media":-5,"transcript":"Taken"}`,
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
	"POST /api/plugins/dream/projects/{id}/sources":                          `{"kind":"image","site":"gallery","media":[3]}`,
	"PUT /api/plugins/mcp/servers/{id}":                                      `{"name":"Taken","address":"https://127.0.0.1:1"}`,
	sharedServer:                                                             `{"shared":true}`,
	"PUT /api/plugins/mcp/servers/{id}/default":                              `{"default":true}`,
	"PUT /api/plugins/mcp/servers/{id}/tools":                                `{"tools":{}}`,
	"PATCH /api/plugins/taste/notes/{id}":                                    `{"text":"Taken"}`,
	"PUT /api/plugins/taste/suggestions/{id}":                                `{"action":"accept"}`,
}

// besideAnother is a Studio that holds another account's things of every kind, each with Private among its words,
// and asks as account 1, which has none.
type besideAnother struct {
	apitest.Fixture
	t     *testing.T
	tools map[string]plugin.Tool
	// other is the other account's ID, and token its MCP token's.
	other int64
	token string
	// found is once the things are the account's own; until then nothing of theirs is shown or sent anywhere.
	found atomic.Bool
	// before is every row but the account's, as remembered after writes rows had changed.
	before string
	writes int64
}

// newBesideAnother calls early while the queue is at work, when the other account has two pictures and a character.
// The rest comes once Studio's own work has ended, so whatever changes after it is a request's: the second picture
// is then made with the first as its reference. A test with nothing to do early may be called alone instead, once
// that work has ended and before the other account has anything.
func newBesideAnother(t *testing.T, early, alone func(*besideAnother)) *besideAnother {
	t.Helper()
	s := &besideAnother{t: t}
	radiance := radiancefake.New()
	f, tools := everyToolOn(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ := io.ReadAll(r.Body)
		if !s.found.Load() && (strings.Contains(string(sent), "Private") || strings.Contains(string(sent), "data:image/")) {
			t.Errorf("%s %s was sent another account's: %.300s", r.Method, r.URL.Path, sent)
		}
		r.Body = io.NopCloser(bytes.NewReader(sent))
		radiance.ServeHTTP(w, r)
	}))
	s.Fixture, s.tools = f, tools
	// A user may use every part, so none is refused before whose the thing is.
	features := map[string]bool{}
	for _, feature := range accounts.Features {
		features[feature.Key] = true
	}
	granted, _ := json.Marshal(features)
	apitest.Exec(t, f, "UPDATE account_groups SET features=?", string(granted))
	account, err := f.DB.Accounts.SignIn(t.Context(), "owner", "Owner", false)
	if err != nil {
		t.Fatal(err)
	}
	s.other = account.ID
	// Asking for the models reads them in.
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	if alone != nil {
		f.Stop()
		alone(s)
	}
	// A token's secret is sealed with its ID, so one made here becomes theirs.
	s.token = apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).ID
	s.picture(s.other, 1, "Private garden")
	s.picture(s.other, 2, "Private garden at dusk")
	apitest.Exec(t, f, "INSERT INTO characters(id,account_id,name,appearance) VALUES (1,?,'Private','tall')", s.other)
	if early != nil {
		early(s)
	}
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
		`UPDATE media SET settings='{"references":[{"id":1,"role":"reference"}]}' WHERE id=2 AND ?1`,
		// Its ID is below those the test's own items count up from.
		"INSERT INTO media(id,account_id,kind,path,mime,prompt,model,width,height,duration,created_at) VALUES (-5,?1,'audio','fixture/voice','audio/mpeg','Private','fixture',0,0,1,1)",
		"INSERT INTO media(id,account_id,kind,path,mime,prompt,model,width,height,duration,created_at) SELECT -6,1,'audio','fixture/mine','audio/mpeg','Mine','fixture',0,0,1,1 WHERE ?1",
		"INSERT INTO voices(id,account_id,name,media,transcript) VALUES (1,?1,'Private',-5,'Private')",
		"INSERT INTO account_preferences VALUES (?1,'{\"chatInstructions\":\"Private\"}') ON CONFLICT DO UPDATE SET value=excluded.value",
		"INSERT INTO queue_controls VALUES (?1,1)",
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
		"INSERT INTO civitai_posts(id,account_id,username,media,title,state,created_at) VALUES (1,?1,'Private','[1]','Private','failed',1)",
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
		`INSERT INTO taste_profiles VALUES (?1,'{"likes":{"text":"Private"}}')`,
		"INSERT INTO dream_accounts(account_id,paused,status) VALUES (?1,0,'learning')",
		"INSERT INTO dream_allocations VALUES (?1,7,7)",
		"INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,error,created_at) VALUES (4,?1,'single','image','failed','Private','Private','Private',1)",
		"INSERT INTO civitai_accounts(account_id,sealed,username) VALUES (?1,x'00','Private')",
		"INSERT INTO civitai_bookmarks(account_id,kind,id,saved_at,note) VALUES (?1,'model',5,1,'Private')",
		"INSERT INTO push_preferences(account_id,job_done,job_failed,dream_quota,dream_paused) VALUES (?1,1,1,1,1)",
		"INSERT INTO reddit_feeds(account_id,id,name,subreddits,user,updated_at) VALUES (?1,'theirs','Private','[]','',1)",
		"INSERT INTO taste_notes(id,account_id,text,created_at) VALUES (1,?1,'Private',1)",
		"INSERT INTO taste_asks(id,account_id,kind,key,phrase,source,weight,created_at) VALUES (1,?1,'want','private','Private','chat',1,1)",
		"INSERT INTO taste_suggestions(id,account_id,kind,key,title,why,change,evidence,preview,created_at) VALUES (1,?1,'always','private','Private','Private','{}',1,1,1)",
		"INSERT INTO mcp_servers(id,account_id,name,address,created_at) VALUES ('theirs',?1,'Private','https://127.0.0.1:1',1)",
		"UPDATE mcp_tokens SET account_id=?1,label='Private'",
		"INSERT INTO push_subscriptions(account_id,device_id,label,endpoint,auth,p256dh,subscribed_at) VALUES (?1,'00000000-0000-4000-8000-000000000001','Private','https://127.0.0.1:1','','',1)",
		"INSERT INTO recipes(account_id,name,kind,model,settings) VALUES (?1,'theirs','image','Private','{}')",
	} {
		apitest.Exec(t, f, query, s.other)
	}
	return s
}

// picture gives an account a picture, which takes the ID id.
func (s *besideAnother) picture(account, id int64, prompt string) {
	s.t.Helper()
	item, err := s.Files.Ingest(s.t.Context(), fmt.Sprint("picture-", id), media.Input{Body: io.NopCloser(strings.NewReader("fixture picture")),
		Record: items.Media{AccountID: account, Kind: "image", MIME: "image/png", Prompt: prompt, Model: "fixture", Verdict: "neutral", Width: 1, Height: 1}})
	if err != nil || item.ID != id {
		s.t.Fatal(item.ID, err)
	}
}

// handOver makes everything the other account has account 1's.
func (s *besideAnother) handOver() {
	s.t.Helper()
	ctx := s.t.Context()
	if err := s.DB.Write(ctx, func(tx *sql.Tx) error {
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
			if _, err := tx.ExecContext(ctx, fmt.Sprintf("UPDATE OR IGNORE %q SET account_id=1 WHERE account_id=?", table), s.other); err != nil {
				return fmt.Errorf("%s: %w", table, err)
			}
		}
		return nil
	}); err != nil {
		s.t.Fatal(err)
	}
	s.found.Store(true)
}

func (s *besideAnother) ask(method, path, body string) (int, string) {
	s.t.Helper()
	r, err := http.NewRequest(method, s.URL+path, strings.NewReader(body))
	if err != nil {
		s.t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	res, err := s.Client.Do(r)
	if err != nil {
		s.t.Fatal(err)
	}
	defer res.Body.Close()
	answer, err := io.ReadAll(res.Body)
	if err != nil {
		s.t.Fatal(err)
	}
	if !s.found.Load() && strings.Contains(string(answer), "Private") {
		s.t.Errorf("%s %s showed another account's: %s", method, path, answer)
	}
	return res.StatusCode, string(answer)
}

func (s *besideAnother) written() (rows int64) {
	s.t.Helper()
	if err := s.DB.Write(s.t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(s.t.Context(), "SELECT total_changes()").Scan(&rows)
	}); err != nil {
		s.t.Fatal(err)
	}
	return rows
}

// remember keeps every row but the account's, for unchanged.
func (s *besideAnother) remember(but int64) {
	s.t.Helper()
	s.before, s.writes = rowsBut(s.t, s.Fixture, but), s.written()
}

// unchanged fails unless every row but the account's is as remembered, reading them only after a write.
func (s *besideAnother) unchanged(but int64, by string) {
	s.t.Helper()
	now := s.written()
	if now == s.writes {
		return
	}
	s.writes = now
	was, rows := strings.Split(s.before, "\n"), strings.Split(rowsBut(s.t, s.Fixture, but), "\n")
	gone := slices.DeleteFunc(slices.Clone(was), func(row string) bool { return slices.Contains(rows, row) })
	added := slices.DeleteFunc(rows, func(row string) bool { return slices.Contains(was, row) })
	if len(gone)+len(added) > 0 {
		s.t.Errorf("%s changed %q\nto %q", by, gone, added)
	}
}

// Another account's things answer as if they weren't there, on every route that names one, even to an
// administrator, and stay as they are. The routes come from the contract, so a new one fails until it is said
// whose the thing it names is.
func TestAnotherAccountsWorkIsNotFound(t *testing.T) {
	t.Parallel()
	s := newBesideAnother(t, func(s *besideAnother) {
		// Nothing is made from what is theirs, which a queue refuses only while it is at work. A job that says it
		// shows their character is made without it.
		apitest.Request(t, s.Fixture, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","parentId":1,"action":"edit","request":{"prompt":"Mine"}}`, nil, 404).Body.Close()
		apitest.Request(t, s.Fixture, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"Mine","references":[{"id":1,"role":"reference"}]}}`, nil, 400).Body.Close()
		apitest.Request(t, s.Fixture, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"Mine","characters":[1]}}`, nil, 202).Body.Close()
		var shows string
		if err := s.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), "SELECT characters FROM jobs").Scan(&shows)
		}); err != nil || shows != "[]" {
			t.Fatalf("a job shows another account's character: %s %v", shows, err)
		}
	}, nil)
	f := s.Fixture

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
		if slices.Contains(routesFor[administrators], route) && route != sharedServer || slices.Contains(routesFor[anyone], route) ||
			slices.ContainsFunc(everyones, func(prefix string) bool { return strings.HasPrefix(m[2], prefix) }) {
			continue
		}
		if paths[route] = filled(m[2], named); paths[route] != "" {
			continue
		}
		if paths[route] = filled(m[2], theirs); paths[route] == "" {
			t.Fatalf("%s names a thing: say in theirs, named or everyones whose it is", route)
		}
		paths[route] = strings.Replace(paths[route], "/tokens/theirs", "/tokens/"+s.token, 1)
		if strings.HasSuffix(route, "/frame") {
			paths[route] += "?at=0"
		}
	}
	routes := slices.Sorted(maps.Keys(paths))
	for _, role := range []string{accounts.Administrator, accounts.User} {
		apitest.Exec(t, f, "UPDATE accounts SET role=? WHERE id=1", role)
		// One made by an earlier request under the same ID would be found.
		apitest.Exec(t, f, "DELETE FROM gallery_collections WHERE account_id=1")
		apitest.Exec(t, f, "DELETE FROM gallery_views WHERE account_id=1")
		s.remember(1)
		for _, route := range routes {
			method, address, _ := strings.Cut(route, " ")
			// An administrator may read this one while it waits: TestAdministratorsReadTheJobsUnfinishedItemsLists.
			if role == accounts.Administrator && route == "GET /api/jobs/{id}" {
				continue
			}
			status, answer := s.ask(method, paths[route], itemBodies[route])
			if status != 404 && !(role == accounts.User && route == sharedServer) && notRefused[route] == "" && filled(address, named) == "" {
				t.Errorf("%s answered %s %d: %s", route, role, status, answer)
			}
			s.unchanged(1, route+" asked by "+role)
		}
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='administrator' WHERE id=1")

	// Nor can they be put to work through a thing of one's own.
	s.picture(1, 3, "Mine")
	s.picture(1, 4, "Mine")
	for _, query := range []string{
		"INSERT INTO characters(id,account_id,name,appearance) VALUES (2,1,'Mine','tall')",
		"INSERT INTO voices(id,account_id,name,media,transcript) VALUES (2,1,'Mine',3,'Mine')",
		"INSERT INTO gallery_collections(account_id,id,name) VALUES (1,'mine','Mine')",
		"INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('mine',1,'Mine','fixture-chat','idle','','',1)",
		"INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (2,1,'Mine','Mine',1)",
		"INSERT INTO dream_projects(id,account_id,name,description,styles,avoid,enabled) VALUES (2,1,'Mine','Mine','[]','',1)",
		"INSERT INTO storyboards(id,account_id,title,brief,created_at,updated_at) VALUES (2,1,'Mine','Mine',1,1)",
	} {
		apitest.Exec(t, f, query)
	}
	s.remember(0)
	type through struct{ method, path, body string }
	put := []through{
		{"DELETE", "/api/library/recipes?name=theirs", ""},
		{"POST", "/api/assistant/animate", `{"generationModel":"fixture-video","ids":[1]}`},
		{"POST", "/api/assistant/animate/prompts", `{"generationModel":"fixture-video","ids":[1]}`},
		{"POST", "/api/assistant/edit", `{"id":1,"change":"Mine"}`},
		{"POST", "/api/assistant/inspect", `{"mediaId":1}`},
		{"POST", "/api/assistant/moodboard", `{"ids":[1,3,4]}`},
		{"POST", "/api/assistant/more", `{"id":1,"model":"fixture-chat"}`},
		{"PUT", "/api/voices/2", `{"name":"Mine","media":-5,"transcript":"Mine"}`},
		{"POST", "/api/voices", `{"name":"Mine","media":-5,"transcript":"Mine"}`},
		{"PUT", "/api/characters/2", `{"name":"Mine","appearance":"tall","face":1}`},
		{"POST", "/api/gallery/collections/mine/media", `{"ids":[1]}`},
		{"POST", "/api/media/join", `{"ids":[1,1]}`},
		{"POST", "/api/plugins/chat/conversations", `{"id":"ABCDEFGHIJKLMNOPQRSTUVWXYZ","model":"fixture-chat","characters":[1]}`},
		{"POST", "/api/plugins/chat/conversations/mine/messages", `{"content":"Read this","files":[1]}`},
		{"POST", "/api/plugins/civitai/bookmarks", `{"add":1,"items":[{"kind":"model","id":5}]}`},
		{"GET", "/api/plugins/civitai/posts/check?id=1", ""},
		{"POST", "/api/plugins/civitai/posts", `{"media":[1]}`},
		{"POST", "/api/plugins/compare/comparisons", `{"prompt":"Mine","mediaIds":[1,3]}`},
		{"PUT", "/api/plugins/dream/chats/mine", `{"projectId":1}`},
		{"POST", "/api/plugins/dream/projects/2/sources", `{"kind":"image","site":"gallery","media":[1]}`},
		{"POST", "/api/plugins/storyboard/storyboards", `{"title":"Mine","characters":[1]}`},
		{"PATCH", "/api/plugins/storyboard/storyboards/2", `{"characters":[1]}`},
		{"PATCH", "/api/queue/position", `{"ids":[11],"position":0}`},
		{"POST", "/api/reference-assets/from-gallery", `{"mediaId":1}`},
	}
	refused := map[through]string{}
	for _, r := range put {
		status, answer := s.ask(r.method, r.path, r.body)
		if refused[r] = answer; status < 400 || status >= 500 {
			t.Errorf("%s %s answered %d: %s", r.method, r.path, status, answer)
		}
		s.unchanged(0, r.method+" "+r.path)
	}
	// Nor reached by the ID of something of one's own that it isn't part of, whoever owns it.
	for _, r := range []through{
		{"PUT", "/api/media/3/upscale", `{"upscaleId":1}`},
		{"DELETE", "/api/plugins/chat/conversations/mine/messages/1", ""},
		{"PUT", "/api/plugins/compare/comparisons/2/winner", `{"mediaId":1}`},
		{"DELETE", "/api/plugins/dream/projects/2/sources/1", ""},
		{"DELETE", "/api/plugins/shares/media/3/theirs", ""},
		{"PATCH", "/api/plugins/storyboard/storyboards/2/shots/1", `{"prompt":"Taken"}`},
	} {
		if status, answer := s.ask(r.method, r.path, r.body); status < 400 || status >= 500 {
			t.Errorf("%s %s answered %d: %s", r.method, r.path, status, answer)
		}
		s.unchanged(0, r.method+" "+r.path)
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
		s.ask(r.method, r.path, r.body)
		s.unchanged(0, r.method+" "+r.path)
	}

	// Their own, the same requests find them. Deleting comes last, and what is within a thing before it.
	apitest.Exec(t, f, "DELETE FROM gallery_collections WHERE account_id=1 AND id='theirs'")
	apitest.Exec(t, f, "DELETE FROM gallery_views WHERE account_id=1")
	s.handOver()
	if _, answer := s.ask("GET", "/api/media/1/derived", ""); !strings.Contains(answer, "Private garden at dusk") {
		t.Errorf("what was made from an item was answered its owner %s", answer)
	}
	for _, r := range put {
		if status, answer := s.ask(r.method, r.path, r.body); status == 404 || answer == refused[r] {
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
		if status, answer := s.ask(method, paths[route], itemBodies[route]); status == 404 {
			t.Errorf("%s answered its owner %d: %s", route, status, answer)
		}
	}
}

// toAsk are what the routes without an ID need so that they answer: a query, which starts with ?, or a body. Where
// a thing is named, it takes the name of the other account's, in capitals: names that differ in case alone are one
// name to Studio, and an answer that says Private is then showing the other's.
var toAsk = map[string]string{
	"POST /api/characters":                     `{"name":"PRIVATE","appearance":"tall"}`,
	"POST /api/estimate":                       `{"kind":"image","model":"fixture-image","request":{"prompt":"Mine"}}`,
	"POST /api/gallery/collections":            `{"name":"PRIVATE"}`,
	"GET /api/gallery/collections/holding":     "?id=1",
	"GET /api/gallery/counts":                  "?kind=image",
	"POST /api/gallery/views":                  `{"name":"PRIVATE","filters":{}}`,
	"POST /api/jobs/check":                     `{"kind":"image","model":"fixture-image","request":{"prompt":"Mine"}}`,
	"GET /api/library/loras":                   "?model=fixture-image",
	"GET /api/library/loras/info":              "?id=fixture-adapter&model=fixture-image",
	"DELETE /api/library/recipes":              "?name=theirs",
	"PUT /api/library/recipes":                 `{"name":"theirs","kind":"image","model":"fixture-image","settings":{}}`,
	"PATCH /api/me":                            `{"name":"Mine"}`,
	"PUT /api/me/features":                     `{"uncensoredModels":false}`,
	"POST /api/media/bulk":                     `{"action":"delete","query":"kind=image"}`,
	"POST /api/plugins/civitai/bookmarks":      `{"items":[{"kind":"model","id":5}],"remove":true}`,
	"POST /api/plugins/civitai/lists":          `{"name":"PRIVATE"}`,
	"PUT /api/plugins/dream/allocation":        `{"imageLimit":3}`,
	"DELETE /api/plugins/dream/discarded":      "?all=true",
	"POST /api/plugins/dream/projects":         `{"name":"PRIVATE","brief":{"description":"Mine"},"constraints":{},"enabled":true}`,
	"PUT /api/plugins/dream/settings":          `{"pauseAfterUnseenImages":5}`,
	"POST /api/plugins/mcp/tokens":             `{"label":"PRIVATE"}`,
	"PUT /api/plugins/push/preferences":        `{"chatReply":false,"dreamPaused":false,"dreamQuota":false,"jobDone":false,"jobFailed":false}`,
	"PUT /api/plugins/reddit/feeds":            `{"feeds":[{"id":"theirs","name":"PRIVATE","subreddits":["pics"]}]}`,
	"POST /api/plugins/storyboard/storyboards": `{"title":"PRIVATE"}`,
	"POST /api/plugins/taste/notes":            `{"text":"PRIVATE"}`,
	"PATCH /api/plugins/taste/profile":         `{"likes":{"refs":[],"text":"Mine"}}`,
	"POST /api/plugins/taste/prompts":          `{"model":"fixture-chat"}`,
	"PATCH /api/preferences":                   `{"chatInstructions":"Mine"}`,
	"POST /api/prompts":                        `{"prompt":"PRIVATE"}`,
	"PUT /api/queue":                           `{"paused":false}`,
	"POST /api/voices":                         `{"name":"PRIVATE","media":-6,"transcript":"Mine"}`,
	"POST /api/voices/starter":                 `{"name":"Irish Man"}`,
}

// notAsked are the routes without an ID that are asked, but not for an answer, with why.
var notAsked = map[string]string{
	"POST /api/assistant":                     "works on what its body names, which the other test asks",
	"POST /api/assistant/animate":             "works on what its body names, which the other test asks",
	"POST /api/assistant/animate/prompts":     "works on what its body names, which the other test asks",
	"POST /api/assistant/edit":                "works on what its body names, which the other test asks",
	"POST /api/assistant/inspect":             "works on what its body names, which the other test asks",
	"POST /api/assistant/moodboard":           "works on what its body names, which the other test asks",
	"POST /api/assistant/more":                "works on what its body names, which the other test asks",
	"POST /api/assistant/trail-step":          "makes a job, which a queue does only at work",
	"POST /api/characters/pictures":           "makes a job, which a queue does only at work",
	"POST /api/jobs":                          "makes a job, which a queue does only at work: the other test asks one",
	"PUT /api/me/password":                    "changes a password, and this account has none",
	"PUT /api/me/username":                    "changes a password's username, and this account has none",
	"POST /api/media/import":                  "takes in a file",
	"POST /api/media/import/url":              "takes in a file",
	"POST /api/media/join":                    "works on what its body names, which the other test asks",
	"POST /api/plugins/chat/files":            "takes in a file",
	"GET /api/plugins/civitai/comments":       "Civitai's own",
	"GET /api/plugins/civitai/enums":          "Civitai's own",
	"POST /api/plugins/civitai/posts":         "works on what its body names, which the other test asks",
	"GET /api/plugins/civitai/posts/check":    "works on what its address names, which the other test asks",
	"POST /api/plugins/civitai/sync":          "asks Civitai, where this account has no account",
	"PUT /api/plugins/civitai/sync":           "asks Civitai, where this account has no account",
	"GET /api/plugins/civitai/thumb":          "Civitai's own",
	"POST /api/plugins/compare/comparisons":   "makes jobs, which a queue does only at work: the other test names an item",
	"POST /api/plugins/dream/reset-limit":     "waits for a limit to be reached",
	"POST /api/plugins/mcp/servers":           "connects to the server first",
	"POST /api/plugins/push/subscriptions":    "takes a browser's keys",
	"GET /api/plugins/reddit/listing":         "Reddit's own",
	"GET /api/plugins/reddit/metadata":        "Reddit's own",
	"GET /api/plugins/reddit/share":           "Reddit's own",
	"GET /api/plugins/reddit/subreddits":      "Reddit's own",
	"GET /api/plugins/reddit/thumb":           "Reddit's own",
	"PATCH /api/queue/position":               "works on what its body names, which the other test asks",
	"POST /api/reference-assets/from-gallery": "works on what its body names, which the other test asks",
	"POST /api/reference-assets/upload":       "takes in a file",
}

// ofEveryone are the routes without an ID whose answer or work takes in every account's, with whose it is for.
var ofEveryone = map[string]map[string]string{
	"GET /api/models/times":     {accounts.Administrator: "how long each model takes here, whoever asked", accounts.User: "how long each model takes here, whoever asked"},
	"GET /api/usage-statistics": {accounts.Administrator: "every account's, for an administrator"},
	"POST /api/queue/cancel":    {accounts.Administrator: "stops every account's, for an administrator"},
}

// withoutID are the contract's routes for anyone signed in that name nothing by an ID, those that read and those
// that change, what takes something away last.
func withoutID() (reads, changes []string) {
	for _, route := range routesFor[signedIn] {
		switch {
		case strings.Contains(route, "{"), route == "GET /api/events": // TestAStreamEndsWithItsSession follows events.
		case strings.HasPrefix(route, "GET "):
			reads = append(reads, route)
		default:
			changes = append(changes, route)
		}
	}
	slices.SortStableFunc(changes, func(a, b string) int { return strings.Count(a, "DELETE ") - strings.Count(b, "DELETE ") })
	return reads, changes
}

// askWithoutID asks a route as toAsk says, and fails if it doesn't answer, unless notAsked says why it won't.
func (s *besideAnother) askWithoutID(route, role string) (int, string) {
	s.t.Helper()
	method, path, _ := strings.Cut(route, " ")
	body := toAsk[route]
	if strings.HasPrefix(body, "?") {
		path, body = path+body, ""
	}
	if body == "" && method != "GET" {
		body = "{}"
	}
	status, answer := s.ask(method, path, body)
	if status >= 400 && notAsked[route] == "" {
		s.t.Errorf("%s answered %s %d: %s", route, role, status, answer)
	}
	return status, answer
}

// Every read that names nothing by an ID answers the same whether another account has things or not, so none is in a
// list, a count, a yes or no, or an ID. Each is asked three times, before the other account has anything, beside
// it and once it is gone, as some answers change by themselves, such as how much memory Studio uses.
func TestReadsAreTheSameBesideAnotherAccount(t *testing.T) {
	t.Parallel()
	reads, _ := withoutID()
	roles := []string{accounts.Administrator, accounts.User}
	everyRead := func(s *besideAnother) map[string]any {
		t.Helper()
		answers := map[string]any{}
		for _, role := range roles {
			apitest.Exec(t, s.Fixture, "UPDATE accounts SET role=? WHERE id=1", role)
			// What was kept of an earlier answer would be answered again.
			apitest.Exec(t, s.Fixture, "INSERT INTO media_revisions VALUES (1,1) ON CONFLICT DO UPDATE SET revision=revision+1")
			apitest.Exec(t, s.Fixture, "DELETE FROM dream_mornings WHERE account_id=1")
			for _, route := range reads {
				status, answer := s.askWithoutID(route, role)
				var said any
				if json.Unmarshal([]byte(answer), &said) != nil {
					said = answer
				}
				answers[route+" asked by "+role] = map[string]any{"status": status, "said": said}
			}
		}
		return answers
	}
	var before map[string]any
	s := newBesideAnother(t, nil, func(s *besideAnother) { before = everyRead(s) })
	// More that only a count, a tag or an ID would show: a finished job of today's with its picture, and a chat read.
	now := time.Now().UnixMilli()
	for _, query := range []string{
		`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,started_at,updated_at,prompt) VALUES (13,?1,'image','fixture-image','{"prompt":"Private"}','done',?2,?2,?2+1000,'Private')`,
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,tags) VALUES (?1,'image','theirs.png',64,64,0,'image/png','Private','fixture-image',?2,13,'["theirs"]')`,
		"INSERT INTO chat_reads(account_id,conversation_id,at,message_id) VALUES (?1,'theirs',?2,1)",
	} {
		apitest.Exec(t, s.Fixture, query, s.other, now)
	}
	beside := everyRead(s)
	apitest.Exec(t, s.Fixture, "DELETE FROM accounts WHERE id=?", s.other)
	after := everyRead(s)
	for _, role := range roles {
		for _, route := range reads {
			if ofEveryone[route][role] != "" {
				continue
			}
			asked := route + " asked by " + role
			if shown := differences("", beside[asked], before[asked], after[asked]); len(shown) > 0 {
				said, alone := fmt.Sprint(beside[asked]), fmt.Sprint(before[asked])
				t.Errorf("%s differs beside another account at %s: %.600s, not %.600s", asked, strings.Join(shown, ", "), said, alone)
			}
		}
	}
}

// differences are the places in an answer that differ from both of two others, leaving out those that change by
// themselves, where the two others differ too. A list of another length than both, which are of one, counts.
func differences(at string, answer, first, last any) (places []string) {
	if reflect.DeepEqual(answer, first) || reflect.DeepEqual(answer, last) {
		return nil
	}
	object, isObject := answer.(map[string]any)
	firstObject, firstIs := first.(map[string]any)
	lastObject, lastIs := last.(map[string]any)
	if isObject && firstIs && lastIs {
		names := maps.Clone(object)
		maps.Copy(names, firstObject)
		for _, name := range slices.Sorted(maps.Keys(names)) {
			places = append(places, differences(at+"."+name, object[name], firstObject[name], lastObject[name])...)
		}
		return places
	}
	list, isList := answer.([]any)
	firstList, firstIs := first.([]any)
	lastList, lastIs := last.([]any)
	if isList && firstIs && lastIs && len(firstList) == len(lastList) {
		if len(list) != len(firstList) {
			return []string{at}
		}
		for i := range list {
			places = append(places, differences(fmt.Sprint(at, "[", i, "]"), list[i], firstList[i], lastList[i])...)
		}
		return places
	}
	if reflect.DeepEqual(first, last) {
		return []string{at}
	}
	return nil
}

// Nothing done to everything of one's own reaches another account's, as an administrator or a user, and nothing of
// theirs is shown or sent to a model by doing it.
func TestChangesLeaveAnotherAccountOut(t *testing.T) {
	t.Parallel()
	_, changes := withoutID()
	for _, role := range []string{accounts.Administrator, accounts.User} {
		t.Run(role, func(t *testing.T) {
			t.Parallel()
			s := newBesideAnother(t, nil, nil)
			apitest.Exec(t, s.Fixture, "UPDATE accounts SET role=? WHERE id=1", role)
			// There is an item to choose.
			s.picture(1, 3, "Mine")
			s.remember(1)
			for _, route := range changes {
				if ofEveryone[route][role] != "" {
					continue
				}
				s.askWithoutID(route, role)
				s.unchanged(1, route+" asked by "+role)
			}
		})
	}
}

// An administrator reads another account's job by its ID while Unfinished Items lists it, and a finished or cleared
// one is its owner's alone.
func TestAdministratorsReadTheJobsUnfinishedItemsLists(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	other, err := f.DB.Accounts.SignIn(t.Context(), "owner", "Owner", false)
	if err != nil {
		t.Fatal(err)
	}
	want := map[int64]bool{}
	for _, job := range []struct {
		status, origin, ref string
		cleared, listed     bool
	}{
		{status: "queued", listed: true}, {status: "running", listed: true}, {status: "cancelling", listed: true}, {status: "failed", listed: true}, {status: "cancelled", listed: true},
		{status: "done"}, {status: "done", cleared: true}, {status: "failed", cleared: true}, {status: "cancelled", cleared: true},
		{status: "failed", origin: "dream", listed: true}, {status: "cancelled", origin: "dream"}, {status: "queued", origin: "dream", ref: "draft"},
	} {
		id := int64(len(want) + 1)
		want[id] = job.listed
		apitest.Exec(t, f, `INSERT INTO jobs(id,account_id,kind,model,request,status,origin,origin_ref,archived_at,created_at,updated_at) VALUES (?,?,'image','fixture','{}',?,?,?,iif(?,1,NULL),1,1)`,
			id, other.ID, job.status, cmp.Or(job.origin, "composer"), job.ref, job.cleared)
	}
	listed := apitest.ReadJSON[[]struct{ ID int64 }](t, apitest.Request(t, f, "GET", "/api/admin/jobs", "", nil, 200))
	for id, open := range want {
		if got := slices.ContainsFunc(listed, func(job struct{ ID int64 }) bool { return job.ID == id }); got != open {
			t.Errorf("job %d is listed %t, not %t", id, got, open)
		}
		status := 404
		if open {
			status = 200
		}
		apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", id), "", nil, status).Body.Close()
	}
	apitest.Exec(t, f, "UPDATE jobs SET account_id=1")
	for id := range want {
		apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", id), "", nil, 200).Body.Close()
	}
}

// rowsBut are every row but the account's. A table that doesn't say whose its rows are, such as a project's versions,
// has the account's where they belong to something of the account's and to nothing of another's.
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
		// belongs are the columns of each table that name a row of a table that does say.
		type link struct{ from, table, to string }
		belongs := map[string][]link{}
		for _, table := range tables {
			if table.owned {
				continue
			}
			rows, err := tx.QueryContext(t.Context(), `SELECT f."from",f."table",f."to" FROM pragma_foreign_key_list(?) f
				WHERE EXISTS(SELECT 1 FROM pragma_table_info(f."table") WHERE name='account_id') ORDER BY f.id,f.seq`, table.name)
			if err != nil {
				return err
			}
			if belongs[table.name], err = database.Collect(rows, func(rows *sql.Rows) (v link, err error) { return v, rows.Scan(&v.from, &v.table, &v.to) }); err != nil {
				return err
			}
		}
		for _, table := range tables {
			query := fmt.Sprintf("SELECT * FROM %q", table.name)
			switch links := belongs[table.name]; {
			case table.name == "accounts":
				query += fmt.Sprint(" WHERE id<>", account)
			case table.owned:
				query += fmt.Sprint(" WHERE account_id<>", account)
			case len(links) > 0:
				var own, another []string
				for _, l := range links {
					of := fmt.Sprintf("EXISTS(SELECT 1 FROM %q p WHERE p.%q=%q.%q AND p.account_id", l.table, l.to, table.name, l.from)
					own, another = append(own, fmt.Sprint(of, "=", account, ")")), append(another, fmt.Sprint(of, "<>", account, ")"))
				}
				query += " WHERE NOT ((" + strings.Join(own, " OR ") + ") AND NOT (" + strings.Join(another, " OR ") + "))"
			}
			if rows, err = tx.QueryContext(t.Context(), query); err != nil {
				return fmt.Errorf("%s: %w", query, err)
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
