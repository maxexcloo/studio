package civitai

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// fakeCivitai is an account's collections behind Civitai's own API, for the key "good".
type fakeCivitai struct {
	mu          sync.Mutex
	next        int64
	collections map[int64]*fakeCollection
	// gone are items Civitai no longer has, which it refuses to collect.
	gone map[int64]bool
	// calls counts the requests each procedure took.
	calls map[string]int
	down  bool
	// stall holds the next read of an account's collections until it closes; stalled closes once
	// that read has arrived.
	stall, stalled chan struct{}
}

type fakeCollection struct {
	// owner is the key of the account it belongs to.
	name, kind, read, owner string
	items                   map[int64]bool
}

func (f *fakeCivitai) add(name, kind string, items ...int64) int64 {
	f.next++
	c := &fakeCollection{name: name, kind: kind, owner: "good", items: map[int64]bool{}}
	for _, id := range items {
		c.items[id] = true
	}
	f.collections[f.next] = c
	return f.next
}

func (f *fakeCivitai) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	stall := f.stall
	if stall != nil && strings.HasSuffix(r.URL.Path, "collection.getAllUser") {
		f.stall = nil
		f.mu.Unlock()
		close(f.stalled)
		select {
		case <-stall:
		case <-r.Context().Done():
		}
		f.mu.Lock()
	}
	defer f.mu.Unlock()
	if f.down {
		w.WriteHeader(503)
		return
	}
	// Two accounts' keys work: painter's and sculptor's.
	key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if key != "good" && key != "other" {
		w.WriteHeader(401)
		io.WriteString(w, `{"error":{"json":{"message":"Please use the public API instead","data":{"code":"UNAUTHORIZED"}}}}`)
		return
	}
	if r.URL.Path == "/me" {
		if key == "other" {
			io.WriteString(w, `{"id":2,"username":"sculptor"}`)
			return
		}
		io.WriteString(w, `{"id":1,"username":"painter"}`)
		return
	}
	procedure := strings.TrimPrefix(r.URL.Path, "/trpc/")
	f.calls[procedure]++
	var body struct {
		JSON struct {
			ID, CollectionID, ModelID, ImageID, ItemID, EntityID int64
			Name, Type, Read, Cursor, EntityType                 string
			ModelIDs, ImageIDs, ItemIDs                          []int64
			Collections                                          []struct{ CollectionID int64 }
		}
	}
	raw := []byte(r.URL.Query().Get("input"))
	if r.Method == "POST" {
		raw, _ = io.ReadAll(r.Body)
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		w.WriteHeader(400)
		return
	}
	in := body.JSON
	refuse := func(status int) {
		w.WriteHeader(status)
		io.WriteString(w, `{"error":{"json":{"message":"Item not found"}}}`)
	}
	answer := func(v any) {
		json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"data": map[string]any{"json": v}}})
	}
	switch procedure {
	case "collection.getAllUser":
		list := []map[string]any{{"id": 900, "name": "Contest", "type": "Image", "mode": "Contest", "isOwner": true},
			{"id": 901, "name": "Someone Else's", "type": "Model", "mode": nil, "isOwner": false}}
		for _, id := range slices.Sorted(maps.Keys(f.collections)) {
			c := f.collections[id]
			if c.owner != key {
				continue
			}
			list = append(list, map[string]any{"id": id, "name": c.name, "type": c.kind, "read": c.read, "mode": nil, "isOwner": true})
		}
		answer(list)
	case "collection.getAllCollectionItems":
		c := f.collections[in.CollectionID]
		if c == nil {
			refuse(404)
			return
		}
		ids := slices.Sorted(maps.Keys(c.items))
		// Two items a page, the second page in the flattened form Civitai is moving to.
		if in.Cursor == "" && len(ids) > 2 {
			answer(map[string]any{"nextCursor": 2, "collectionItems": fakeItems(c.kind, ids[:2])})
			return
		}
		if in.Cursor != "" {
			flat := []any{map[string]int{"nextCursor": -1, "collectionItems": 1}, []int{}}
			for _, id := range ids[2:] {
				n := len(flat)
				flat[1] = append(flat[1].([]int), n)
				flat = append(flat, map[string]int{"type": n + 1, "data": n + 2}, strings.ToLower(c.kind), map[string]int{"id": n + 3}, id)
			}
			text, _ := json.Marshal(flat)
			json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"data": string(text)}})
			return
		}
		answer(map[string]any{"nextCursor": nil, "collectionItems": fakeItems(c.kind, ids)})
	case "collection.upsert":
		if c := f.collections[in.ID]; c != nil {
			c.name = in.Name
			answer(map[string]any{"id": in.ID})
			return
		}
		id := f.add(in.Name, in.Type)
		f.collections[id].read, f.collections[id].owner = in.Read, key
		answer(map[string]any{"id": id})
	case "collection.bulkSaveItems", "collection.saveItem":
		ids := append(append(in.ModelIDs, in.ImageIDs...), in.ModelID, in.ImageID)
		if len(in.Collections) > 0 {
			in.CollectionID = in.Collections[0].CollectionID
		}
		c := f.collections[in.CollectionID]
		if c == nil || slices.ContainsFunc(ids, func(id int64) bool { return f.gone[id] }) {
			refuse(404)
			return
		}
		for _, id := range ids {
			if id > 0 {
				c.items[id] = true
			}
		}
		answer(map[string]any{"status": "added"})
	case "collection.removeFromCollection":
		for _, id := range append(in.ItemIDs, in.ItemID) {
			delete(f.collections[in.CollectionID].items, id)
		}
		answer(map[string]any{})
	case "commentv3.getSection":
		// An image's two threads over two pages; a model has none, and anything else isn't there.
		switch {
		case in.EntityType == "model":
			answer(map[string]any{"comments": []any{}, "rootIds": []int64{}, "children": map[string]any{}, "nextCursor": nil})
		case in.EntityType != "image" || in.EntityID != 10:
			refuse(404)
		case in.Cursor == "":
			answer(map[string]any{
				"comments": []map[string]any{
					{"id": 1, "content": "<p>Lovely <strong>ink</strong></p>", "createdAt": "2026-11-02T00:00:00.000Z", "reactionCount": 3, "user": map[string]any{"username": "robin"}},
					{"id": 2, "content": "<p>Thanks</p>", "createdAt": "2026-11-02T01:00:00.000Z", "user": map[string]any{"username": "painter"}},
					{"id": 3, "deleted": true, "content": "", "createdAt": "2026-11-02T02:00:00.000Z", "user": nil},
				},
				"rootIds":    []int64{1, 3},
				"children":   map[string]any{"1": map[string]any{"ids": []int64{2}, "nextCursor": nil}},
				"nextCursor": "next",
			})
		default:
			answer(map[string]any{
				"comments":   []map[string]any{{"id": 4, "content": "<p>Older</p>", "createdAt": "2026-11-01T00:00:00.000Z", "user": map[string]any{"username": "wren"}}},
				"rootIds":    []int64{4},
				"children":   map[string]any{},
				"nextCursor": nil,
			})
		}
	default:
		w.WriteHeader(404)
	}
}

func fakeItems(kind string, ids []int64) []map[string]any {
	items := []map[string]any{}
	for _, id := range ids {
		items = append(items, map[string]any{"type": strings.ToLower(kind), "data": map[string]any{"id": id}})
	}
	return items
}

// syncFixture is a Studio account beside a fake Civitai account.
type syncFixture struct {
	t       *testing.T
	s       *service
	civitai *fakeCivitai
	account store.Account
}

func newSyncFixture(t *testing.T) *syncFixture {
	civitai := &fakeCivitai{collections: map[int64]*fakeCollection{}, gone: map[int64]bool{}, calls: map[string]int{}}
	upstream := httptest.NewServer(civitai)
	t.Cleanup(upstream.Close)
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	files, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(t.Context(), "civitai", files); err != nil {
		t.Fatal(err)
	}
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	s := &service{client: client}
	s.Store, s.DataDir, s.Context = db, dir, context.Background()
	s.Publish = func(int64, string, any) error { return nil }
	return &syncFixture{t: t, s: s, civitai: civitai, account: account}
}

func (f *syncFixture) exec(query string, args ...any) {
	f.t.Helper()
	if err := f.s.Store.Write(f.t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(f.t.Context(), query, args...)
		return err
	}); err != nil {
		f.t.Fatal(err)
	}
}

// save puts items in a list of the account's, making the list.
func (f *syncFixture) save(list int64, name, kind string, ids ...int64) {
	f.exec("INSERT OR IGNORE INTO civitai_lists(id,account_id,name) VALUES (?,?,?)", list, f.account.ID, name)
	for _, id := range ids {
		f.exec("INSERT OR IGNORE INTO civitai_bookmarks(account_id,kind,id,saved_at) VALUES (?,?,?,1)", f.account.ID, kind, id)
		f.exec("INSERT INTO civitai_list_items VALUES (?,?,?,?)", list, f.account.ID, kind, id)
	}
}

// connect sets the account's key through the route.
func (f *syncFixture) connect(key string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	plugin.Handle(f.s.connect).Serve(w, httptest.NewRequest("PUT", "/sync", strings.NewReader(`{"key":"`+key+`"}`)), f.account)
	// The route starts a sync, which finishes before the test goes on.
	for deadline := time.Now().Add(10 * time.Second); w.Code == 200; time.Sleep(time.Millisecond) {
		status, err := f.s.syncStatus(f.t.Context(), f.account.ID)
		if err != nil || time.Now().After(deadline) {
			f.t.Fatalf("the first sync reads %+v, %v", status, err)
		}
		if status.SyncedAt > 0 && !status.Syncing {
			break
		}
	}
	return w
}

func (f *syncFixture) sync() {
	f.t.Helper()
	if _, err := f.s.syncLists(f.t.Context(), f.account.ID); err != nil {
		f.t.Fatal(err)
	}
}

// lists are the account's lists by name, each with its items as "kind id".
func (f *syncFixture) lists() map[string]string {
	f.t.Helper()
	out := map[string]string{}
	err := f.s.Store.Read(f.t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(f.t.Context(), `SELECT name,coalesce((SELECT group_concat(kind||' '||id,', ' ORDER BY kind,id)
			FROM civitai_list_items WHERE list_id=l.id),'') FROM civitai_lists l WHERE account_id=?`, f.account.ID)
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
		f.t.Fatal(err)
	}
	return out
}

// held is Civitai's collections as "name kind", each with its item IDs.
func (f *syncFixture) held() map[string]string {
	out := map[string]string{}
	for _, c := range f.civitai.collections {
		out[c.name+" "+c.kind] = fmt.Sprint(slices.Sorted(maps.Keys(c.items)))
	}
	return out
}

func (f *syncFixture) want(what string, got, want map[string]string) {
	f.t.Helper()
	if !maps.Equal(got, want) {
		f.t.Fatalf("%s: got %v, want %v", what, got, want)
	}
}

func TestSyncMergesAdditionsAndFollowsRemovals(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.save(1, "Favourites", "model", 1)
	f.save(1, "Favourites", "media", 7)
	models := f.civitai.add("favourites", "Model", 2, 3, 4)
	f.civitai.add("Landscapes", "Image", 8)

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
	f.want("lists", f.lists(), map[string]string{"Favourites": "media 7, model 1, model 2, model 3, model 4", "Landscapes": "media 8"})
	f.want("collections", f.held(), map[string]string{"favourites Model": "[1 2 3 4]", "Favourites Image": "[7]", "Landscapes Image": "[8]"})
	for _, c := range f.civitai.collections {
		if c.name == "Favourites" && c.read != "Private" {
			t.Fatalf("the new collection reads %q", c.read)
		}
	}

	// An item removed on either side leaves the other, and stays saved in Studio.
	delete(f.civitai.collections[models].items, 2)
	f.exec("DELETE FROM civitai_list_items WHERE kind='model' AND id=1")
	f.sync()
	f.want("lists", f.lists(), map[string]string{"Favourites": "media 7, model 3, model 4", "Landscapes": "media 8"})
	f.want("collections", f.held(), map[string]string{"favourites Model": "[3 4]", "Favourites Image": "[7]", "Landscapes Image": "[8]"})
	var saved int
	f.s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM civitai_bookmarks WHERE kind='model' AND id=2").Scan(&saved)
	})
	if saved != 1 {
		t.Fatal("an item removed on Civitai is no longer saved")
	}

	// A rename follows either way.
	f.civitai.collections[models].name = "Best Models"
	f.exec("UPDATE civitai_lists SET name='Scenery' WHERE name='Landscapes'")
	f.sync()
	f.want("lists", f.lists(), map[string]string{"Best Models": "media 7, model 3, model 4", "Scenery": "media 8"})
	f.want("collections", f.held(), map[string]string{"Best Models Model": "[3 4]", "Best Models Image": "[7]", "Scenery Image": "[8]"})

	// A list deleted in Studio leaves its collection alone and stays gone; a collection deleted on
	// Civitai takes its items out of the list.
	f.exec("DELETE FROM civitai_lists WHERE name='Scenery'")
	delete(f.civitai.collections, models)
	f.sync()
	f.want("lists", f.lists(), map[string]string{"Best Models": "media 7"})
	f.want("collections", f.held(), map[string]string{"Best Models Image": "[7]", "Scenery Image": "[8]"})
}

func TestSyncKeepsWhatCivitaiRefuses(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.civitai.gone[9] = true
	f.save(1, "Portraits", "media", 5, 9)
	f.connect("good")
	f.want("lists", f.lists(), map[string]string{"Portraits": "media 5, media 9"})
	f.want("collections", f.held(), map[string]string{"Portraits Image": "[5]"})

	// The refused item isn't offered again, and a sync Civitai doesn't answer changes nothing.
	asked := f.civitai.calls["collection.saveItem"]
	f.sync()
	if f.civitai.calls["collection.saveItem"] != asked {
		t.Fatal("a refused item was offered again")
	}
	f.civitai.down = true
	f.s.syncAccount(t.Context(), f.account.ID)
	status, err := f.s.syncStatus(t.Context(), f.account.ID)
	if err != nil || status.Failed == "" || status.SyncedAt == 0 {
		t.Fatalf("a failed sync reads %+v, %v", status, err)
	}
	f.want("lists", f.lists(), map[string]string{"Portraits": "media 5, media 9"})
}

func TestReconnectingDuringASyncKeepsTheLists(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.save(1, "Favourites", "model", 1)
	f.civitai.add("favourites", "Model", 2)
	f.connect("good")
	f.want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2"})

	// A sync holding painter's key and links is under way when sculptor's key arrives.
	stall, stalled, ended := make(chan struct{}), make(chan struct{}), make(chan struct{})
	f.civitai.mu.Lock()
	f.civitai.stall, f.civitai.stalled = stall, stalled
	f.civitai.mu.Unlock()
	go func() {
		f.s.syncAccount(context.Background(), f.account.ID)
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
	f.want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2"})
	f.want("collections", f.held(), map[string]string{"favourites Model": "[1 2]", "Favourites Model": "[1 2]"})
	f.sync()
	f.want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2"})
}

func TestAConnectionsFirstSyncRemovesNothing(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.save(1, "Favourites", "model", 1)
	f.save(2, "Scenery", "media", 7)
	models := f.civitai.add("favourites", "Model", 2)
	f.connect("good")
	f.want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2", "Scenery": "media 7"})

	// Civitai reads empty when the same account connects again: one collection has no items and
	// the other is gone. Nothing leaves a list, and Civitai gets the items back.
	clear(f.civitai.collections[models].items)
	for id, c := range f.civitai.collections {
		if c.kind == "Image" {
			delete(f.civitai.collections, id)
		}
	}
	f.connect("good")
	f.want("lists", f.lists(), map[string]string{"Favourites": "model 1, model 2", "Scenery": "media 7"})
	f.want("collections", f.held(), map[string]string{"favourites Model": "[1 2]", "Scenery Image": "[7]"})
}
