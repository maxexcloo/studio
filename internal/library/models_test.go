package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func modelRecords(t *testing.T) (*store.Store, func(id string) (string, bool)) {
	t.Helper()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if err := Import(t.Context(), db, []Entry{
		{Kind: "models", ID: "listed", Name: "Listed", Data: []byte(`{"kind":"image"}`)},
		{Kind: "models", ID: "left", Name: "Left", Data: []byte(`{"kind":"image"}`)},
		{Kind: "models", ID: "MiniMax_H3_Image", Name: "Held", Data: []byte(`{"kind":"image"}`)},
		{Kind: "models", ID: "words", Name: "Words", Data: []byte(`{"kind":"chat"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	return db, func(id string) (data string, reviewed bool) {
		t.Helper()
		if err := db.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRow("SELECT json_remove(data,'$.civitai'),reviewed_at IS NOT NULL FROM library_items WHERE owner_id=0 AND kind='models' AND id=?", id).Scan(&data, &reviewed)
		}); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		return data, reviewed
	}
}

func dreams(t *testing.T, data string) any {
	t.Helper()
	var held map[string]any
	if err := json.Unmarshal([]byte(data), &held); err != nil {
		t.Fatal(err)
	}
	return held["dream"]
}

// Dream's old list and the old uncensored defaults move onto Library's records once, and what an
// administrator changes there after that stays.
func TestTakeModelsMovesTheOldSettingsOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, record := modelRecords(t)
	const key = "plugins.dream.models"
	write := func(query string, args ...any) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, query, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
	write("INSERT INTO studio_settings(key,value) VALUES (?,?),(?,?)", key, `["listed","grok-imagine-video"]`,
		versionsSetting, `[{"Kind":"image","Model":"listed","Version":"open"}]`)
	take := func(ctx context.Context) {
		t.Helper()
		if err := TakeModels(ctx, db, key, nil, false); err != nil {
			t.Fatal(err)
		}
	}
	take(ctx)
	for id, want := range map[string]any{"listed": true, "grok-imagine-video": true, "left": false, "MiniMax_H3_Image": false, "words": nil} {
		if data, _ := record(id); dreams(t, data) != want {
			t.Errorf("%s holds %s, want Use in Dream %v", id, data, want)
		}
	}
	if data, reviewed := record("listed"); !strings.Contains(data, `"uncensoredVersion":"open"`) {
		t.Errorf("listed holds %s, reviewed %t", data, reviewed)
	}
	if data, reviewed := record("grok-imagine-video"); !reviewed || !strings.Contains(data, `"kind":"video"`) {
		t.Errorf("a cloud model without a record got %s, reviewed %t", data, reviewed)
	}
	write("UPDATE library_items SET data=json_set(data,'$.dream',json('false')) WHERE id='listed'")
	take(ctx)
	if data, _ := record("listed"); dreams(t, data) != false {
		t.Errorf("a second start changed it back: %s", data)
	}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		var left int
		if err := tx.QueryRow("SELECT count(*) FROM studio_settings WHERE key IN (?,?)", key, versionsSetting).Scan(&left); err != nil || left != 0 {
			t.Errorf("%d old settings are left: %v", left, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Without a list, Dream keeps every local model but the one it always left out.
func TestTakeModelsWithoutAListKeepsEveryModel(t *testing.T) {
	t.Parallel()
	db, record := modelRecords(t)
	if err := TakeModels(t.Context(), db, "plugins.dream.models", nil, false); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]any{"listed": nil, "left": nil, "MiniMax_H3_Image": false} {
		if data, _ := record(id); dreams(t, data) != want {
			t.Errorf("%s holds %s, want Use in Dream %v", id, data, want)
		}
	}
}

// An account without Uncensored Models neither reads a record's Uncensored Version nor loses it by saving.
func TestAnUncensoredVersionIsKeptFromThoseWithoutAccess(t *testing.T) {
	t.Parallel()
	db, _ := modelRecords(t)
	data := json.RawMessage(`{"kind":"image","uncensoredVersion":"open"}`)
	if err := Import(t.Context(), db, []Entry{{Kind: "models", ID: "pair", Name: "Pair", Data: data}}); err != nil {
		t.Fatal(err)
	}
	usual, open := accounts.Account{ID: 1}, accounts.Account{ID: 1}
	open.Access.Features = map[string]bool{"uncensoredModels": true}
	for name, c := range map[string]struct {
		a     accounts.Account
		shown bool
	}{"without": {usual, false}, "with": {open, true}} {
		e := Entry{Kind: "models", ID: "pair", Data: data}
		if hideVersion(c.a, &e); strings.Contains(string(e.Data), "open") != c.shown {
			t.Errorf("an account %s access reads %s", name, e.Data)
		}
	}
	e := Entry{Kind: "models", ID: "pair", Data: json.RawMessage(`{"kind":"image","uncensoredVersion":"guess"}`)}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error { return keepVersion(t.Context(), tx, usual, &e) }); err != nil || !strings.Contains(string(e.Data), `"open"`) {
		t.Errorf("saving without access left %s: %v", e.Data, err)
	}
}
