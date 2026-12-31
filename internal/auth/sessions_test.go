package auth

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A kept session never outlives what ends or changes it.
func TestAKeptSessionFollowsEveryChange(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s, err := New(ctx, db, config.Auth{Mode: "local"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := db.Accounts.SetUp(ctx, PasswordIdentity("admin"), "Admin", "hash")
	if err != nil {
		t.Fatal(err)
	}
	group := accounts.Group{ID: "readers", Name: "Readers", Features: map[string]bool{"loras": true}}
	if err := db.Accounts.SaveGroup(ctx, admin.ID, group); err != nil {
		t.Fatal(err)
	}
	person, err := db.Accounts.SaveAdminAccount(ctx, admin.ID, accounts.AdminAccount{Subject: PasswordIdentity("person"), Name: "Person", Role: accounts.User, GroupID: &group.ID})
	if err != nil {
		t.Fatal(err)
	}
	// signIn starts a session and reads it, so it is kept.
	signIn := func() *http.Request {
		t.Helper()
		r := httptest.NewRequest("GET", "/", nil)
		token, _, err := s.session(r, accounts.Account{ID: person.ID})
		if err != nil {
			t.Fatal(err)
		}
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
		if _, err := s.Authenticate(httptest.NewRecorder(), r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	read := func(r *http.Request) (Session, bool) {
		session, err := s.Authenticate(httptest.NewRecorder(), r)
		return session, err == nil
	}

	r := signIn()
	first, _ := read(r)
	first.Account.Access.Features["loras"] = false
	if again, ok := read(r); !ok || !again.Account.Access.Features["loras"] {
		t.Fatal("one request changed another's account")
	}
	if kept, ok := s.sessions.kept[first.Key]; !ok || kept.writes != db.Writes() {
		t.Fatal("the session isn't kept")
	}
	group.Features = map[string]bool{"loras": false}
	if err := db.Accounts.SaveGroup(ctx, admin.ID, group); err != nil {
		t.Fatal(err)
	}
	if session, ok := read(r); !ok || session.Account.Access.Features["loras"] {
		t.Fatal("a group's change didn't reach a kept session")
	}
	if _, err := db.Accounts.RenameAccount(ctx, person.ID, "Someone"); err != nil {
		t.Fatal(err)
	}
	if session, ok := read(r); !ok || session.Account.Name != "Someone" {
		t.Fatal("a rename didn't reach a kept session")
	}

	for name, end := range map[string]func(*http.Request) error{
		"signing out": func(r *http.Request) error { return s.Logout(httptest.NewRecorder(), r) },
		"revoking it": func(r *http.Request) error {
			devices, err := db.Accounts.SessionDevices(ctx, person.ID, s.SessionKey(r))
			if err != nil {
				return err
			}
			for _, d := range devices {
				if d.Current {
					_, err = db.Accounts.RevokeSessionDevice(ctx, person.ID, d.ID)
				}
			}
			return err
		},
		"ending the others": func(*http.Request) error {
			_, err := db.Accounts.RevokeOtherSessions(ctx, person.ID, "another")
			return err
		},
		"changing the account": func(*http.Request) error {
			_, err := db.Accounts.EditAdminAccount(ctx, admin.ID, person.ID, accounts.AccountPatch{})
			return err
		},
		"a password change": func(r *http.Request) error {
			if err := db.Accounts.SetPassword(ctx, person.ID, person.ID, "other"); err != nil {
				return err
			}
			_, err := db.Accounts.RevokeOtherSessions(ctx, person.ID, "another")
			return err
		},
		"any other write": func(*http.Request) error {
			return db.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.Exec("DELETE FROM sessions WHERE account_id=?", person.ID)
				return err
			})
		},
	} {
		r := signIn()
		if err := end(r); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if _, ok := read(r); ok {
			t.Errorf("a kept session outlived %s", name)
		}
	}

	// What another process writes shows once the time is up.
	r = signIn()
	key := s.SessionKey(r)
	kept := s.sessions.kept[key]
	kept.account.Name, kept.until = "Stale", time.Now().Add(-time.Second)
	s.sessions.kept[key] = kept
	if session, ok := read(r); !ok || session.Account.Name != "Someone" {
		t.Error("a session was kept past its time")
	}
}

// A session's use is noted on the way to every answer, so a long write mustn't hold the page up for it.
func TestALongWriteHoldsUpNoRequest(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s, err := New(ctx, db, config.Auth{Mode: "local"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := db.Accounts.SetUp(ctx, PasswordIdentity("admin"), "Admin", "hash")
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/", nil)
	token, key, err := s.session(r, admin)
	if err != nil {
		t.Fatal(err)
	}
	r.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
	old := time.Now().Add(-2 * sessionTouch)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec("UPDATE sessions SET used_at=?", old.Unix())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	holding, release, wrote := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		wrote <- db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.Exec("UPDATE accounts SET name=name")
			close(holding)
			<-release
			return err
		})
	}()
	<-holding
	answered := make(chan error, 1)
	go func() {
		_, err := s.Authenticate(httptest.NewRecorder(), r)
		answered <- err
	}()
	select {
	case err := <-answered:
		if err != nil {
			t.Errorf("a request during a long write: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Error("a request waited for a long write")
	}
	close(release)
	if err := <-wrote; err != nil {
		t.Fatal(err)
	}
	// Nothing holds up the next request's note now, but a busy machine may take a while over it.
	s.touchWait = time.Minute
	w := httptest.NewRecorder()
	if _, err := s.Authenticate(w, r); err != nil {
		t.Fatal(err)
	}
	if _, used, err := db.Accounts.Session(ctx, key); err != nil || time.Since(used) > sessionTouch || len(w.Result().Cookies()) != 1 {
		t.Errorf("the next request should note the use: %v, %v", used, err)
	}
}
