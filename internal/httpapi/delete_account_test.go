package httpapi_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// rowsOf counts what each table holds of an account, but for the vectors and themes Taste may make meanwhile.
func rowsOf(t *testing.T, f apitest.Fixture, account int64) map[string]int {
	t.Helper()
	held := map[string]int{}
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), `SELECT t.name,c.name FROM pragma_table_list t, pragma_table_info(t.name) c
			WHERE t.schema='main' AND t.type='table' AND (c.name IN ('account_id','owner_id','reviewed_by','saved_by') OR t.name='accounts' AND c.name='id')
				AND t.name NOT IN ('taste_vectors','taste_themes')`)
		if err != nil {
			return err
		}
		columns, err := database.Collect(rows, func(rows *sql.Rows) (c [2]string, err error) { return c, rows.Scan(&c[0], &c[1]) })
		if err != nil {
			return err
		}
		for _, c := range columns {
			var n int
			if err := tx.QueryRowContext(t.Context(), fmt.Sprintf("SELECT count(*) FROM %q WHERE %q=?", c[0], c[1]), account).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				held[c[0]] += n
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return held
}

// Delete User erases the files and records of that account alone, and its sign-in can't bring it back.
func TestDeleteUserErasesEverythingOfTheirs(t *testing.T) {
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture")
	t.Setenv("STUDIO_TEST_SIGNING", strings.Repeat("s", 32))
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "civitai": civitai.Plugin{}, "compare": compare.Plugin{}, "dream": dream.Plugin{}, "mcp": mcp.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "compare": {Enabled: true}, "taste": {Enabled: true},
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"dream":   {Enabled: true},
			"mcp":     {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}},
		func(s *plugin.Services) { s.DataDir = t.TempDir() })
	ctx := t.Context()
	account := func(subject string) int64 {
		a, err := f.DB.Accounts.SignIn(ctx, subject, subject, false)
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	leaver, stayer, earlier := account("leaver"), account("stayer"), account("earlier")
	file := func(owner int64, body string) string {
		item, err := f.Files.Ingest(ctx, fmt.Sprintf("%d-%s", owner, body), media.Input{Body: io.NopCloser(strings.NewReader(body)),
			Record: items.Media{AccountID: owner, Kind: "image", MIME: "image/png", Prompt: body, Model: "fixture", Verdict: "neutral", Width: 1, Height: 1}})
		if err != nil {
			t.Fatal(err)
		}
		opened, err := f.Files.Open(item, false)
		if err != nil {
			t.Fatal(err)
		}
		opened.Close()
		return opened.Name()
	}
	fill := func(id int64) {
		name := fmt.Sprintf("a%d", id)
		for _, query := range []string{
			"INSERT INTO characters(account_id,name,appearance) VALUES (?1,?2,'tall')",
			"INSERT INTO voices(account_id,name,media,transcript) SELECT ?1,?2,min(id),'t' FROM media WHERE account_id=?1 HAVING count(*)>0",
			"INSERT INTO account_preferences VALUES (?1,'{}') ON CONFLICT DO NOTHING",
			"INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES (?2,?1,'A chat','m','idle','','',1)",
			"INSERT INTO chat_messages(conversation_id,turn,role,value) SELECT ?2,'t','user','{}' WHERE ?1",
			"INSERT INTO chat_reads(account_id,conversation_id,at,message_id) VALUES (?1,?2,1,1)",
			"INSERT INTO chat_files(account_id,name,mime,data,created_at) VALUES (?1,?2,'text/plain',x'00',CAST(unixepoch('now')*1000 AS INTEGER))",
			"INSERT INTO taste_notes(account_id,text,created_at) VALUES (?1,?2,1)",
			"INSERT INTO civitai_accounts(account_id,sealed,username) VALUES (?1,x'00',?2)",
			"INSERT INTO mcp_servers(id,account_id,name,address,sealed,created_at) VALUES (?2,?1,'Server','https://example.com',x'00',1)",
			"INSERT INTO mcp_tokens(id,account_id,label,token_hash,created_at) VALUES (?2,?1,'Agent',?2,1)",
			"INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled) VALUES (?1,?2,'','[]','',0)",
			"INSERT INTO comparisons(account_id,title,prompt,created_at) VALUES (?1,?2,'p',1)",
			"INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (?1,'styles',?2,'Own','','{}',0,1)",
			"INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version,reviewed_by) VALUES (0,'styles',?2,'Shared','','{}',0,1,?1)",
			"UPDATE library_item_versions SET saved_by=?1 WHERE id=?2",
		} {
			apitest.Exec(t, f, query, id, name)
		}
	}
	for _, id := range []int64{leaver, stayer, earlier} {
		fill(id)
	}
	own, both, kept := file(leaver, "only the leaver's"), file(leaver, "held by both"), file(earlier, "the earlier account's")
	if again := file(stayer, "held by both"); again != both {
		t.Fatalf("the same file is stored twice: %s %s", both, again)
	}
	apitest.Exec(t, f, "UPDATE accounts SET deleted=1,disabled=1 WHERE id=?", earlier)
	stays, before := rowsOf(t, f, stayer), rowsOf(t, f, earlier)
	if held := rowsOf(t, f, leaver); held["chat_files"] != 1 || held["chat_reads"] != 1 {
		t.Fatal("the fixture didn't fill the account")
	}

	path := fmt.Sprintf("/api/admin/accounts/%d", leaver)
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	if left := rowsOf(t, f, leaver); len(left) != 0 {
		t.Errorf("the deleted account left %v", left)
	}
	if after := rowsOf(t, f, stayer); fmt.Sprint(after) != fmt.Sprint(stays) {
		t.Errorf("another account changed: %v, was %v", after, stays)
	}
	if after := rowsOf(t, f, earlier); fmt.Sprint(after) != fmt.Sprint(before) {
		t.Errorf("an account deleted earlier changed: %v, was %v", after, before)
	}
	var sharedLeft int
	if err := f.DB.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM library_items WHERE owner_id=0 AND id=?1)
			+(SELECT count(*) FROM library_item_versions WHERE owner_id=0 AND id=?1)`, fmt.Sprintf("a%d", leaver)).Scan(&sharedLeft)
	}); err != nil || sharedLeft != 2 {
		t.Errorf("what they added to the shared Library should stay: %d %v", sharedLeft, err)
	}
	if _, err := os.Stat(own); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("their file is still on disk: %v", err)
	}
	for _, path := range []string{both, kept} {
		if _, err := os.Stat(path); err != nil {
			t.Errorf("a file another account holds went: %v", err)
		}
	}

	apitest.Request(t, f, "DELETE", path, "", nil, 404).Body.Close()
	if _, err := f.DB.Accounts.SignIn(ctx, "leaver", "leaver", false); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("the deleted account signed back in: %v", err)
	}
	if _, err := f.DB.Accounts.SaveAdminAccount(ctx, 1, accounts.AdminAccount{Subject: "leaver", Name: "Back", Role: accounts.User}); err != nil {
		t.Fatal(err)
	}
	if back := account("leaver"); back == leaver || rowsOf(t, f, back)["media"] != 0 {
		t.Errorf("adding them again should start afresh: %d", back)
	}

	// A stop part way through is finished at the next start, which leaves everyone else alone.
	if err := f.DB.Accounts.DeleteAccount(ctx, 1, stayer); err != nil {
		t.Fatal(err)
	}
	httpapi.API{DB: f.DB, Media: f.Files, Queue: f.Queue, Events: events.New()}.EraseDeleted(context.WithoutCancel(ctx))
	if left := rowsOf(t, f, stayer); len(left) != 0 {
		t.Errorf("the interrupted erasing left %v", left)
	}
	if _, err := os.Stat(both); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the file nobody holds any more is still on disk: %v", err)
	}
	if after := rowsOf(t, f, earlier); fmt.Sprint(after) != fmt.Sprint(before) {
		t.Errorf("starting erased an account deleted earlier: %v, was %v", after, before)
	}
}
