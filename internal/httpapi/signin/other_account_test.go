package signin_test

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type otherAccount struct {
	Error   string `json:"error"`
	Code    string `json:"code"`
	Account int64  `json:"account"`
}

// A page open for one account while another is signed in is refused on every route that needs an
// account, before its handler runs. The routes come from the contract, so a new one is covered.
func TestAPageOfAnotherAccountsIsRefusedEverywhere(t *testing.T) {
	f := apitest.PluginStudio(t, "http://127.0.0.1:1",
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "shares": shares.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "shares": {Enabled: true}})
	me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	theirs := map[string]string{"Studio-Account": fmt.Sprint(me.ID + 1)}
	// Library names what media hold and Chat ends cut replies as Studio starts, which may still be
	// under way, so that work ends first and whatever is written after it is a request's.
	f.Stop()
	// changed counts every row changed on the one connection Studio writes through, whatever wrote it.
	changed := func() (rows int64) {
		t.Helper()
		if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), "SELECT total_changes()").Scan(&rows)
		}); err != nil {
			t.Fatal(err)
		}
		return rows
	}

	contract, err := os.ReadFile("../../../frontend/src/api/types.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	// Those that sign their caller in themselves or need no account, as a shared page's.
	open := regexp.MustCompile(`^(/api/ping|/api/ready|/api/auth/|/api/sign-in|/api/shares/)`)
	parameter := regexp.MustCompile(`\{[^}]+\}`)
	before, asked := changed(), 0
	for _, m := range regexp.MustCompile(`(?m)^  "([A-Z]+) (/api/[^"]*)": \{`).FindAllStringSubmatch(string(contract), -1) {
		if open.MatchString(m[2]) {
			continue
		}
		r, err := http.NewRequest(m[1], f.URL+parameter.ReplaceAllString(m[2], "1"), strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Studio-Account", theirs["Studio-Account"])
		res, err := f.Client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		got := apitest.ReadJSON[otherAccount](t, res)
		if res.StatusCode == 404 && got.Error == "API route not found" {
			continue // A plugin's that this Studio leaves off, or a setting's.
		}
		asked++
		if res.StatusCode != 409 || got.Code != "other-account" || got.Account != me.ID || got.Error == "" {
			t.Errorf("%s %s answered %d %+v", m[1], m[2], res.StatusCode, got)
		}
	}
	if asked < 150 {
		t.Errorf("only %d routes refused it", asked)
	}
	// An event stream names the account in its address, as it can set no headers.
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/events?age=1&studio-account=%d", me.ID+1), "", nil, http.StatusConflict).Body.Close()
	if now := changed(); now != before {
		t.Errorf("the refused requests changed %d rows", now-before)
	}

	// Text typed under one account never reaches the other; the page's own and a script's do.
	draft := func(text string, headers map[string]string, status int) {
		t.Helper()
		apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatDraft":"`+text+`"}`, headers, status).Body.Close()
	}
	kept := func(want string) {
		t.Helper()
		if got := apitest.ReadJSON[struct{ ChatDraft string }](t, apitest.Request(t, f, "GET", "/api/preferences", "", nil, 200)); got.ChatDraft != want {
			t.Errorf("the draft is %q, not %q", got.ChatDraft, want)
		}
	}
	draft("Mine", map[string]string{"Studio-Account": fmt.Sprint(me.ID)}, 200)
	if changed() == before {
		t.Error("a request that was served isn't counted")
	}
	draft("Theirs", theirs, http.StatusConflict)
	kept("Mine")
	draft("A script's", nil, 200)
	kept("A script's")
	apitest.Request(t, f, "GET", "/api/ping", "", theirs, 200).Body.Close()
}

// Naming an account signs no one in as it, and a session that has ended, or whose account is off or
// gone, is answered as ended whichever account the page names.
func TestNamingAnAccountIsNoSignIn(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]string{
		"disabled":  "UPDATE accounts SET disabled=1 WHERE id=?",
		"deleted":   "DELETE FROM accounts WHERE id=?",
		"signedOut": "DELETE FROM sessions WHERE account_id=?",
	} {
		f, _, _ := oidcStudio(t, config.Auth{PasswordSignIn: true})
		apitest.Request(t, f, "GET", "/api/me", "", map[string]string{"Studio-Account": "1"}, 401).Body.Close()
		account, err := auth.CreateAdmin(t.Context(), f.DB, "ada", "correct horse")
		if err != nil {
			t.Fatal(err)
		}
		ada := account.ID
		apitest.Request(t, f, "POST", "/api/sign-in", `{"username":"ada","password":"correct horse"}`, nil, 204).Body.Close()
		mine, theirs := map[string]string{"Studio-Account": fmt.Sprint(ada)}, map[string]string{"Studio-Account": fmt.Sprint(ada + 1)}
		apitest.Request(t, f, "GET", "/api/me", "", mine, 200).Body.Close()
		apitest.Request(t, f, "GET", "/api/me", "", theirs, 409).Body.Close()
		if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.Exec(end, ada)
			return err
		}); err != nil {
			t.Fatal(name, err)
		}
		for _, headers := range []map[string]string{mine, theirs} {
			res := apitest.Request(t, f, "GET", "/api/me", "", headers, 401)
			if got := apitest.ReadJSON[otherAccount](t, res); got.Code != "" || !strings.Contains(got.Error, "Sign in") {
				t.Errorf("%s: %+v", name, got)
			}
		}
	}
}
