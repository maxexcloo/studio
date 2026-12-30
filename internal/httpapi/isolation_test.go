package httpapi_test

import (
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
)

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
	"POST /api/plugins/civitai/media/{id}/import":                            `{}`,
}

// Another account's chats, chat files and items answer as if they weren't there, on every route that
// names one, even to an administrator. The routes come from the contract, so a new one is covered.
func TestAnotherAccountsWorkIsNotFound(t *testing.T) {
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture")
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "civitai": civitai.Plugin{}, "shares": shares.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "shares": {Enabled: true},
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}}},
		func(s *plugin.Services) { s.DataDir = t.TempDir() })
	ctx := t.Context()
	other, err := f.DB.Accounts.SignIn(ctx, "owner", "Owner", false)
	if err != nil {
		t.Fatal(err)
	}
	item, err := f.Files.Ingest(ctx, "owned", media.Input{Body: io.NopCloser(strings.NewReader("fixture picture")),
		Record: items.Media{AccountID: other.ID, Kind: "image", MIME: "image/png", Prompt: "a private garden", Model: "fixture", Verdict: "neutral", Width: 1, Height: 1}})
	if err != nil {
		t.Fatal(err)
	}
	apitest.Exec(t, f, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,head)
		VALUES ('owned',?,'Private','fixture-chat','idle','','',1,1)`, other.ID)
	apitest.Exec(t, f, `INSERT INTO chat_messages(id,conversation_id,turn,role,value,content) VALUES (1,'owned','t','user','{"role":"user","content":"Hi"}','Hi')`)
	apitest.Exec(t, f, "INSERT INTO chat_files(id,account_id,name,mime,data) VALUES (1,?,'notes.txt','text/plain','Private')", other.ID)

	// snapshot reads every row a request could have changed.
	snapshot := func() string {
		var out strings.Builder
		if err := f.DB.Read(ctx, func(tx *sql.Tx) error {
			for _, table := range []string{"chat_conversations", "chat_files", "chat_messages", "jobs", "media", "media_shares"} {
				rows, err := tx.QueryContext(ctx, "SELECT * FROM "+table)
				if err != nil {
					return err
				}
				columns, err := rows.Columns()
				if err != nil {
					return err
				}
				values := make([]sql.NullString, len(columns))
				into := make([]any, len(columns))
				for i := range values {
					into[i] = &values[i]
				}
				for rows.Next() {
					if err := rows.Scan(into...); err != nil {
						return err
					}
					fmt.Fprintln(&out, table, values)
				}
				if err := rows.Err(); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	before := snapshot()
	ask := func(method, path, body string) (int, string) {
		t.Helper()
		r, err := http.NewRequest(method, f.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", f.URL)
		res, err := f.Client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		answer, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, string(answer)
	}

	contract, err := os.ReadFile("../../frontend/src/api/types.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	names := strings.NewReplacer("{messageId}", "1", "{callId}", "call", "{fileId}", "1", "{share}", "1", "{link}", "1", "{chat}", "owned")
	routes := regexp.MustCompile(`(?m)^  "([A-Z]+) (/api[^"]*(?:/media/\{id\}|/chat/conversations/\{id\}|/chat/files/\{fileId\}|/shares/chats/\{chat\}|/shares/links/\{link\})[^"]*)"`).FindAllStringSubmatch(string(contract), -1)
	if len(routes) < 30 {
		t.Fatalf("found only %d per-item routes", len(routes))
	}
	paths := map[string]string{}
	for _, m := range routes {
		id := fmt.Sprint(item.ID)
		if strings.Contains(m[2], "/conversations/") {
			id = "owned"
		}
		path := strings.Replace(names.Replace(m[2]), "{id}", id, 1)
		if strings.HasSuffix(path, "/frame") {
			path += "?at=0"
		}
		paths[m[1]+" "+m[2]] = path
		route := m[1] + " " + m[2]
		status, answer := ask(m[1], paths[route], itemBodies[route])
		if route == "GET /api/media/{id}/derived" && strings.TrimSpace(answer) == "[]" {
			continue // A list, which is as empty for an item that doesn't exist.
		}
		if status != 404 {
			t.Errorf("%s answered %d: %s", route, status, answer)
		}
		if after := snapshot(); after != before {
			t.Fatalf("%s changed something:\n%s\nwas:\n%s", route, after, before)
		}
	}

	// Nor can they be attached to a chat of one's own.
	apitest.Exec(t, f, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('mine',1,'Mine','fixture-chat','idle','','',1)`)
	before = snapshot()
	if status, answer := ask("POST", "/api/plugins/chat/conversations/mine/messages", `{"content":"Read this","files":[1]}`); status != 400 || snapshot() != before {
		t.Errorf("another account's file was sent: %d %s", status, answer)
	}

	// Their own, the same IDs open.
	apitest.Exec(t, f, "UPDATE media SET account_id=1")
	apitest.Exec(t, f, "UPDATE chat_conversations SET account_id=1")
	apitest.Exec(t, f, "UPDATE chat_files SET account_id=1")
	for _, route := range []string{"GET /api/media/{id}", "GET /api/media/{id}/file", "GET /api/plugins/chat/conversations/{id}", "GET /api/plugins/chat/files/{fileId}"} {
		if status, answer := ask("GET", paths[route], ""); status != 200 {
			t.Errorf("%s answered its owner %d: %s", route, status, answer)
		}
	}
}
