package mcp

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// A server's tools reach Chat under its name with its token sent, their replies as plain text; the
// token is never returned, and only an administrator reaches Studio's own network.
func TestOutsideServerToolsReachChat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newStore(t)
	admin := accounts.Account{Role: accounts.Administrator}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&admin.ID)
	}); err != nil {
		t.Fatal(err)
	}
	outside := sdk.NewServer(&sdk.Implementation{Name: "home"}, nil)
	outside.AddTool(&sdk.Tool{Name: "turn.on", Description: "Turn a light on.", InputSchema: json.RawMessage(`{"type":"object"}`)},
		func(_ context.Context, r *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: `{"jobs":[{"id":1,"status":"queued"}],"got":` + string(r.Params.Arguments) + `}`}}}, nil
		})
	outside.AddTool(&sdk.Tool{Name: "snapshot", Description: "A camera's picture.", InputSchema: json.RawMessage(`{"type":"object"}`)},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.ImageContent{MIMEType: "image/png", Data: []byte("png")}}}, nil
		})
	handler := sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return outside }, nil)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	s := &service{key: []byte(strings.Repeat("k", 32)), Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}}
	add := func(a accounts.Account, token string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"name": "Home Assistant", "address": upstream.URL, "token": token})
		r := httptest.NewRequestWithContext(ctx, "POST", "/servers", strings.NewReader(string(body)))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		plugin.Handle(s.saveServer).Serve(w, r, a)
		return w
	}
	if w := add(admin, "wrong"); w.Code != 502 {
		t.Fatalf("a wrong token was saved: %d", w.Code)
	}
	body, _ := json.Marshal(map[string]string{"name": "---", "address": upstream.URL, "token": "secret-token"})
	badNameReq := httptest.NewRequestWithContext(ctx, "POST", "/servers", strings.NewReader(string(body)))
	badNameReq.Header.Set("Content-Type", "application/json")
	badNameRec := httptest.NewRecorder()
	plugin.Handle(s.saveServer).Serve(badNameRec, badNameReq, admin)
	if badNameRec.Code != 400 {
		t.Fatalf("a punctuation-only server name was accepted: %d", badNameRec.Code)
	}
	if w := add(accounts.Account{ID: admin.ID, Role: "user"}, "secret-token"); w.Code != 502 {
		t.Fatalf("an ordinary account reached a private address: %d", w.Code)
	}
	w := add(admin, "secret-token")
	if w.Code != 200 || strings.Contains(w.Body.String(), "secret-token") {
		t.Fatalf("saving gave %d %s", w.Code, w.Body)
	}
	var saved outsideServer
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if tools, _, err := s.chatTools(ctx, admin, nil); err != nil || len(tools) != 0 {
		t.Fatalf("a chat with no servers was offered %v, %v", tools, err)
	}
	tools, away, err := s.chatTools(ctx, admin, []string{saved.ID, "gone"})
	if err != nil || len(away) != 0 {
		t.Fatal(away, err)
	}
	tool, ok := tools["home_assistant__turn_on"]
	if !ok {
		t.Fatalf("offered %v", tools)
	}
	got, err := tool.Call(ctx, admin, json.RawMessage(`{"light":"desk"}`))
	if err != nil || got.(map[string]string)["result"] != `{"jobs":[{"id":1,"status":"queued"}],"got":{"light":"desk"}}` {
		t.Fatalf("the call gave %v, %v", got, err)
	}
	// A picture a tool returns reaches the model.
	shot, err := tools["home_assistant__snapshot"].Call(ctx, admin, nil)
	if images, ok := shot.(plugin.Images); err != nil || !ok || len(images.Images) != 1 || images.Images[0].MIME != "image/png" {
		t.Fatalf("the picture call gave %v, %v", shot, err)
	}
	// Settings lists every tool, and one turned off leaves Chat.
	r := httptest.NewRequestWithContext(ctx, "GET", "/servers/"+saved.ID+"/tools", nil)
	r.SetPathValue("id", saved.ID)
	w = httptest.NewRecorder()
	plugin.Handle(s.listServerTools).Serve(w, r, admin)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"name":"turn.on"`) || !strings.Contains(w.Body.String(), `"changes":true`) {
		t.Fatalf("listing gave %d %s", w.Code, w.Body)
	}
	r = httptest.NewRequestWithContext(ctx, "PUT", "/servers/"+saved.ID+"/tools", strings.NewReader(`{"tools":{"turn.on":"off"}}`))
	r.Header.Set("Content-Type", "application/json")
	r.SetPathValue("id", saved.ID)
	w = httptest.NewRecorder()
	plugin.Handle(s.chooseServerTools).Serve(w, r, admin)
	if w.Code != 200 {
		t.Fatalf("choosing gave %d %s", w.Code, w.Body)
	}
	if tools, _, err = s.chatTools(ctx, admin, []string{saved.ID}); err != nil || len(tools) != 1 {
		t.Fatalf("a tool turned off was offered: %v, %v", tools, err)
	}
	// A server ticked for new chats says so.
	r = httptest.NewRequestWithContext(ctx, "PUT", "/servers/"+saved.ID+"/default", strings.NewReader(`{"default":true}`))
	r.Header.Set("Content-Type", "application/json")
	r.SetPathValue("id", saved.ID)
	w = httptest.NewRecorder()
	plugin.Handle(s.tickServer).Serve(w, r, admin)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"default":true`) {
		t.Fatalf("ticking gave %d %s", w.Code, w.Body)
	}
	// A server an administrator offers to everyone reaches another account's chats, unchangeable there.
	other := accounts.Account{Role: "user"}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('other','Other','user') RETURNING id").Scan(&other.ID)
	}); err != nil {
		t.Fatal(err)
	}
	r = httptest.NewRequestWithContext(ctx, "PUT", "/servers/"+saved.ID+"/shared", strings.NewReader(`{"shared":true}`))
	r.Header.Set("Content-Type", "application/json")
	r.SetPathValue("id", saved.ID)
	w = httptest.NewRecorder()
	plugin.Handle(s.shareServer).Serve(w, r, admin)
	if w.Code != 200 {
		t.Fatalf("sharing gave %d %s", w.Code, w.Body)
	}
	theirs, err := s.outsideServers(ctx, other.ID)
	if err != nil || len(theirs) != 1 || theirs[0].Mine || !theirs[0].Shared || theirs[0].Default {
		t.Fatalf("the other account sees %+v, %v", theirs, err)
	}
	// Another account can't change it, so its token never goes where they point it.
	trap := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("a shared server's token went elsewhere") }))
	defer trap.Close()
	r = httptest.NewRequestWithContext(ctx, "PUT", "/servers/"+saved.ID, strings.NewReader(`{"name":"Home Assistant","address":"`+trap.URL+`"}`))
	r.Header.Set("Content-Type", "application/json")
	r.SetPathValue("id", saved.ID)
	w = httptest.NewRecorder()
	plugin.Handle(s.saveServer).Serve(w, r, other)
	if w.Code != 404 {
		t.Fatalf("another account's change gave %d %s", w.Code, w.Body)
	}
	// It answers them with the tool its owner left on.
	if tools, away, err = s.chatTools(ctx, other, []string{saved.ID}); err != nil || len(away) != 0 || len(tools) != 1 {
		t.Fatalf("the other account's chat was offered %v, away %v, %v", tools, away, err)
	}
	// An owner no longer an administrator offers it to no one.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET role='user' WHERE id=?", admin.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if theirs, err := s.outsideServers(ctx, other.ID); err != nil || len(theirs) != 0 {
		t.Fatalf("a former administrator's server is still offered: %+v, %v", theirs, err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET role='administrator' WHERE id=?", admin.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// Chat keeps a server's tool list a while; Settings reads it afresh and says it doesn't answer.
	upstream.Close()
	if tools, away, err = s.chatTools(ctx, admin, []string{saved.ID}); err != nil || len(away) != 0 || len(tools) != 1 {
		t.Fatalf("the kept tool list wasn't offered: %v, away %v, %v", tools, away, err)
	}
	if _, err := s.listTools(ctx, admin, theirs[0], true); err == nil {
		t.Fatal("an unreachable server answered a fresh read")
	}
	s.lists = nil
	if _, away, err = s.chatTools(ctx, admin, []string{saved.ID}); err != nil || len(away) != 1 {
		t.Fatalf("an unreachable server was not named: %v, %v", away, err)
	}
}

// clashing is an account with two servers whose tools' names read the same in Chat, within one and between them.
func clashing(t *testing.T) (*service, accounts.Account) {
	t.Helper()
	db := newStore(t)
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO accounts(id,subject,name) VALUES (1,'owner','Owner');
			INSERT INTO mcp_servers(id,account_id,name,address,created_at) VALUES ('one',1,'Home','http://one',0),('two',1,'Home!','http://two',0)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	kept := func(names ...string) toolList {
		list := toolList{at: time.Now()}
		for _, name := range names {
			list.tools = append(list.tools, &sdk.Tool{Name: name, Description: name})
		}
		return list
	}
	return &service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}, lists: map[string]toolList{
		"one\nhttp://one\n": kept("door.state", "door_state"), "two\nhttp://two\n": kept("door state", "lock"),
	}}, accounts.Account{ID: 1}
}

// Two tools whose names read the same in Chat never stand for each other: the first keeps the name and
// the others are left out, each logged once however often Chat gathers its tools.
func TestToolsOfOneChatNameAreNotMixedUp(t *testing.T) {
	s, a := clashing(t)
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	for range 2 {
		tools, away, err := s.chatTools(t.Context(), a, []string{"one", "two"})
		if err != nil || len(away) != 0 {
			t.Fatal(away, err)
		}
		if len(tools) != 2 || tools["home__door_state"].Description != "door.state" || tools["home__lock"].Description != "lock" {
			t.Errorf("offered %q as home__door_state, of %d tools", tools["home__door_state"].Description, len(tools))
		}
	}
	if said := strings.Count(logs.String(), "left out"); said != 2 {
		t.Errorf("two tools left out were logged %d times: %s", said, logs.String())
	}
}

// Always Allow is for the tool Chat offered, never one of the same name the person turned off.
func TestAlwaysAllowLeavesAToolTurnedOffAlone(t *testing.T) {
	t.Parallel()
	s, a := clashing(t)
	if err := s.saveChoices(t.Context(), a, "one", map[string]string{"door.state": "off"}); err != nil {
		t.Fatal(err)
	}
	if err := s.allowTool(t.Context(), a, []string{"one", "two"}, "home__door_state"); err != nil {
		t.Fatal(err)
	}
	o, err := s.outsideServer(t.Context(), a, "one")
	if err != nil || o.Tools["door.state"] != "off" || o.Tools["door_state"] != "always" {
		t.Errorf("chosen %v, %v", o.Tools, err)
	}
}

func newStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(t.Context(), "mcp", files); err != nil {
		t.Fatal(err)
	}
	return db
}
