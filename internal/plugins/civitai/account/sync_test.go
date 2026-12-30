package account

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"maps"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
)

// syncFixture is a Studio account beside a fake Civitai account, with what syncs them.
type syncFixture struct {
	*civitaitest.Fixture
	s *Service
}

func newSyncFixture(t *testing.T) *syncFixture {
	f := civitaitest.New(t)
	return &syncFixture{f, New(f.Services, site.New(f.Services, f.Client, ""), func(fn func()) { go fn() })}
}

// connect sets the account's key through the route.
func (f *syncFixture) connect(key string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	plugin.Handle(f.s.Connect).Serve(w, httptest.NewRequest("PUT", "/sync", strings.NewReader(`{"key":"`+key+`"}`)), f.Account)
	// The route starts a sync, which finishes before the test goes on.
	for deadline := time.Now().Add(10 * time.Second); w.Code == 200; time.Sleep(time.Millisecond) {
		status, err := f.s.syncStatus(f.T.Context(), f.Account.ID)
		if err != nil || time.Now().After(deadline) {
			f.T.Fatalf("the first sync reads %+v, %v", status, err)
		}
		if status.SyncedAt > 0 && !status.Syncing {
			break
		}
	}
	return w
}

func (f *syncFixture) sync() {
	f.T.Helper()
	if _, err := f.s.syncLists(f.T.Context(), f.Account.ID); err != nil {
		f.T.Fatal(err)
	}
}

// lists are the account's lists by name, each with its items as "kind id".
func (f *syncFixture) lists() map[string]string {
	f.T.Helper()
	out := map[string]string{}
	err := f.s.Store.Read(f.T.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(f.T.Context(), `SELECT name,coalesce((SELECT group_concat(kind||' '||id,', ' ORDER BY kind,id)
			FROM civitai_list_items WHERE list_id=l.id),'') FROM civitai_lists l WHERE account_id=?`, f.Account.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name, items string
			if err := rows.Scan(&name, &items); err != nil {
				return err
			}
			out[name] = items
		}
		return rows.Err()
	})
	if err != nil {
		f.T.Fatal(err)
	}
	return out
}

// held is Civitai's collections as "name kind", each with its item IDs.
func (f *syncFixture) held() map[string]string {
	out := map[string]string{}
	for _, c := range f.Civitai.Collections {
		out[c.Name+" "+c.Kind] = fmt.Sprint(slices.Sorted(maps.Keys(c.Items)))
	}
	return out
}

func TestSyncMergesAdditionsAndFollowsRemovals(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.Save(1, "Favourites", "model", 1)
	f.Save(1, "Favourites", "media", 7)
	models := f.Civitai.Add("favourites", "Model", 2, 3, 4)
	f.Civitai.Add("Landscapes", "Image", 8)

	if w := f.connect("bad"); w.Code != 400 {
		t.Fatalf("a refused key answered %d: %s", w.Code, w.Body)
	}
	w := f.connect("good")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"username":"painter"`) || strings.Contains(w.Body.String(), "good") {
		t.Fatalf("connecting answered %d: %s", w.Code, w.Body)
	}
	var sealed []byte
	f.s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT sealed FROM civitai_accounts").Scan(&sealed)
	})
	if len(sealed) == 0 || bytes.Contains(sealed, []byte("good")) {
		t.Fatalf("the key is stored as %q", sealed)
	}

	// Both sides gain what the other had; the list's images get a private collection of their own.
	f.Want("lists", f.lists(), map[string]string{"Favourites": "media 7, model 1, model 2, model 3, model 4", "Landscapes": "media 8"})
	f.Want("collections", f.held(), map[string]string{"favourites Model": "[1 2 3 4]", "Favourites Image": "[7]", "Landscapes Image": "[8]"})
	for _, c := range f.Civitai.Collections {
		if c.Name == "Favourites" && c.Read != "Private" {
			t.Fatalf("the new collection reads %q", c.Read)
		}
	}

	// An item removed on either side leaves the other, and stays saved in Studio.
	delete(f.Civitai.Collections[models].Items, 2)
	f.Exec("DELETE FROM civitai_list_items WHERE kind='model' AND id=1")
	f.sync()
	f.Want("lists", f.lists(), map[string]string{"Favourites": "media 7, model 3, model 4", "Landscapes": "media 8"})
	f.Want("collections", f.held(), map[string]string{"favourites Model": "[3 4]", "Favourites Image": "[7]", "Landscapes Image": "[8]"})
	var saved int
	f.s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM civitai_bookmarks WHERE kind='model' AND id=2").Scan(&saved)
	})
	if saved != 1 {
		t.Fatal("an item removed on Civitai is no longer saved")
	}

	// A rename follows either way.
	f.Civitai.Collections[models].Name = "Best Models"
	f.Exec("UPDATE civitai_lists SET name='Scenery' WHERE name='Landscapes'")
	f.sync()
	f.Want("lists", f.lists(), map[string]string{"Best Models": "media 7, model 3, model 4", "Scenery": "media 8"})
	f.Want("collections", f.held(), map[string]string{"Best Models Model": "[3 4]", "Best Models Image": "[7]", "Scenery Image": "[8]"})

	// A list deleted in Studio leaves its collection alone and stays gone; a collection deleted on
	// Civitai takes its items out of the list.
	f.Exec("DELETE FROM civitai_lists WHERE name='Scenery'")
	delete(f.Civitai.Collections, models)
	f.sync()
	f.Want("lists", f.lists(), map[string]string{"Best Models": "media 7"})
	f.Want("collections", f.held(), map[string]string{"Best Models Image": "[7]", "Scenery Image": "[8]"})
}

func TestSyncKeepsWhatCivitaiRefuses(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.Civitai.Gone[9] = true
	f.Save(1, "Portraits", "media", 5, 9)
	f.connect("good")
	f.Want("lists", f.lists(), map[string]string{"Portraits": "media 5, media 9"})
	f.Want("collections", f.held(), map[string]string{"Portraits Image": "[5]"})

	// The refused item isn't offered again, and a sync Civitai doesn't answer changes nothing.
	asked := f.Civitai.Calls["collection.saveItem"]
	f.sync()
	if f.Civitai.Calls["collection.saveItem"] != asked {
		t.Fatal("a refused item was offered again")
	}
	f.Civitai.Down = true
	f.s.syncAccount(t.Context(), f.Account.ID)
	status, err := f.s.syncStatus(t.Context(), f.Account.ID)
	if err != nil || status.Failed == "" || status.SyncedAt == 0 {
		t.Fatalf("a failed sync reads %+v, %v", status, err)
	}
	f.Want("lists", f.lists(), map[string]string{"Portraits": "media 5, media 9"})
}

func TestReconnectingDuringASyncKeepsTheLists(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.Save(1, "Favourites", "model", 1)
	f.Civitai.Add("favourites", "Model", 2)
	f.connect("good")
	f.Want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2"})

	// A sync holding painter's key and links is under way when sculptor's key arrives.
	stall, stalled, ended := make(chan struct{}), make(chan struct{}), make(chan struct{})
	f.Civitai.Mu.Lock()
	f.Civitai.Stall, f.Civitai.Stalled = stall, stalled
	f.Civitai.Mu.Unlock()
	go func() {
		f.s.syncAccount(context.Background(), f.Account.ID)
		close(ended)
	}()
	<-stalled
	w := f.connect("other")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"username":"sculptor"`) {
		t.Fatalf("connecting again answered %d: %s", w.Code, w.Body)
	}
	select {
	case <-ended:
	default:
		t.Fatal("the sync under way outlived the new connection")
	}
	close(stall)

	// The lists keep their items, which go to sculptor's own collection; painter's is untouched.
	f.Want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2"})
	f.Want("collections", f.held(), map[string]string{"favourites Model": "[1 2]", "Favourites Model": "[1 2]"})
	f.sync()
	f.Want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2"})
}

func TestAConnectionsFirstSyncRemovesNothing(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.Save(1, "Favourites", "model", 1)
	f.Save(2, "Scenery", "media", 7)
	models := f.Civitai.Add("favourites", "Model", 2)
	f.connect("good")
	f.Want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2", "Scenery": "media 7"})

	// Civitai reads empty when the same account connects again: one collection has no items and
	// the other is gone. Nothing leaves a list, and Civitai gets the items back.
	clear(f.Civitai.Collections[models].Items)
	for id, c := range f.Civitai.Collections {
		if c.Kind == "Image" {
			delete(f.Civitai.Collections, id)
		}
	}
	f.connect("good")
	f.Want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2", "Scenery": "media 7"})
	f.Want("collections", f.held(), map[string]string{"favourites Model": "[1 2]", "Scenery Image": "[7]"})
}
