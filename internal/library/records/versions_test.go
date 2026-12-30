package records

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A record marked uncensored hides itself and its versions, those saved before it was included, from an
// account without Uncensored Models, and a change reads only the version it last saw.
func TestReadsShowOnlyWhatAnAccountMaySee(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), librarytest.Store(t)
	usual, open := accounts.Account{}, accounts.Account{}
	open.Access.Features = map[string]bool{"uncensoredModels": true}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		e, err := Save(ctx, tx, Entry{Kind: "loras", ID: "ink", Name: "Ink", Data: json.RawMessage(`{}`)}, 0)
		if err != nil {
			return err
		}
		if seen, err := Versions(ctx, tx, usual, 0, "loras", "ink", 0, 10); err != nil || len(seen) != 1 {
			t.Errorf("before it was marked: %+v %v", seen, err)
		}
		e.Uncensored = true
		if _, err = Save(ctx, tx, e, 0); err != nil {
			return err
		}
		if e, err := Shared(ctx, tx, "loras", "ink"); err != nil || e.Version != 2 {
			t.Errorf("the shared record is %+v, %v", e, err)
		}
		if _, err := Shared(ctx, tx, "loras", "gone"); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("a record that isn't there gives %v", err)
		}
		for name, c := range map[string]struct {
			a         accounts.Account
			versions  int
			now, past error
		}{"without": {usual, 0, sql.ErrNoRows, nil}, "with": {open, 2, nil, nil}} {
			if seen, err := Versions(ctx, tx, c.a, 0, "loras", "ink", 0, 10); err != nil || len(seen) != c.versions {
				t.Errorf("an account %s access sees %d versions, %v", name, len(seen), err)
			}
			if _, err := SharedAt(ctx, tx, c.a, "loras", "ink", 2); !errors.Is(err, c.now) {
				t.Errorf("an account %s access reads the current version with %v", name, err)
			}
			if _, err := SharedAt(ctx, tx, c.a, "loras", "ink", 1); !errors.Is(err, sql.ErrNoRows) {
				t.Errorf("an account %s access reads an old version as current with %v", name, err)
			}
			if _, err := VersionAt(ctx, tx, c.a, 0, "loras", "ink", 2); !errors.Is(err, c.now) {
				t.Errorf("an account %s access reads the marked version with %v", name, err)
			}
			if _, err := VersionAt(ctx, tx, c.a, 0, "loras", "ink", 1); !errors.Is(err, c.past) {
				t.Errorf("an account %s access reads the first version with %v", name, err)
			}
		}
		if older, err := Versions(ctx, tx, open, 0, "loras", "ink", 2, 10); err != nil || len(older) != 1 || older[0].Version != 1 {
			t.Errorf("before version 2 there is %+v, %v", older, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if all, err := AllShared(ctx, db, "loras"); err != nil || len(all) != 1 || all["ink"].Version != 2 {
		t.Errorf("all shared LoRAs are %+v, %v", all, err)
	}
}

// A person's own record of a kind and ID beside the shared one is another record: each read gives the one it
// is asked for, and never the other's versions or marks.
func TestReadsTellAnAccountsOwnRecordFromTheSharedOne(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), librarytest.Store(t)
	usual := accounts.Account{ID: 7}
	put := func(tx *sql.Tx, owner int64, id string, uncensored bool, names ...string) {
		t.Helper()
		for version, name := range names {
			e := Entry{Owner: owner, Kind: "loras", ID: id, Name: name, Data: json.RawMessage(`{}`), Uncensored: uncensored, Version: int64(version)}
			if _, err := Save(ctx, tx, e, 0); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		put(tx, 0, "ink", false, "Shared 1", "Shared 2")
		put(tx, 7, "ink", false, "Own 1", "Own 2", "Own 3")
		put(tx, 7, "mine", false, "Mine")
		put(tx, 0, "fog", true, "Marked")
		put(tx, 7, "fog", false, "Own Fog")
		put(tx, 0, "sea", false, "Shared Sea")
		put(tx, 7, "sea", true, "Own Marked Sea")

		if e, err := Shared(ctx, tx, "loras", "ink"); err != nil || e.Name != "Shared 2" {
			t.Errorf("Shared gives %q, %v", e.Name, err)
		}
		if e, err := Shared(ctx, tx, "loras", "mine"); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("Shared gives someone's own %q, %v", e.Name, err)
		}
		if e, err := SharedAt(ctx, tx, usual, "loras", "ink", 2); err != nil || e.Name != "Shared 2" {
			t.Errorf("SharedAt gives %q, %v", e.Name, err)
		}
		if e, err := SharedAt(ctx, tx, usual, "loras", "ink", 3); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("SharedAt gives someone's own %q, %v", e.Name, err)
		}
		for _, c := range []struct {
			owner int64
			id    string
			names []string
		}{{0, "ink", []string{"Shared 2", "Shared 1"}}, {7, "ink", []string{"Own 3", "Own 2", "Own 1"}}, {0, "mine", []string{}},
			{0, "fog", []string{}}, {7, "fog", []string{"Own Fog"}}, {0, "sea", []string{"Shared Sea"}}, {7, "sea", []string{}}} {
			seen, err := Versions(ctx, tx, usual, c.owner, "loras", c.id, 0, 10)
			names := []string{}
			for _, v := range seen {
				names = append(names, v.Name)
			}
			if err != nil || !slices.Equal(names, c.names) {
				t.Errorf("the versions of %d's %s are %q, %v, want %q", c.owner, c.id, names, err, c.names)
			}
		}
		for owner, want := range map[int64]string{0: "Shared 1", 7: "Own 1"} {
			if e, err := VersionAt(ctx, tx, usual, owner, "loras", "ink", 1); err != nil || e.Name != want {
				t.Errorf("VersionAt gives %d's as %q, %v, want %q", owner, e.Name, err, want)
			}
		}
		if e, err := VersionAt(ctx, tx, usual, 0, "loras", "ink", 3); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("VersionAt gives someone's own %q, %v", e.Name, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	all, err := AllShared(ctx, db, "loras")
	if err != nil || len(all) != 3 || all["ink"].Name != "Shared 2" || all["fog"].Name != "Marked" || all["sea"].Name != "Shared Sea" {
		t.Errorf("AllShared gives %+v, %v", all, err)
	}
}
