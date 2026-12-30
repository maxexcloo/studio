package records

import (
	"database/sql"
	"encoding/json"
	"errors"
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
