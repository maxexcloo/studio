package records

import (
	"database/sql"
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// An account without Uncensored Models neither reads a record's Uncensored Version nor loses it by saving.
func TestAnUncensoredVersionIsKeptFromThoseWithoutAccess(t *testing.T) {
	t.Parallel()
	db := librarytest.Store(t)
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
		if HideVersion(c.a, &e); strings.Contains(string(e.Data), "open") != c.shown {
			t.Errorf("an account %s access reads %s", name, e.Data)
		}
	}
	e := Entry{Kind: "models", ID: "pair", Data: json.RawMessage(`{"kind":"image","uncensoredVersion":"guess"}`)}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error { return KeepVersion(t.Context(), tx, usual, &e) }); err != nil || !strings.Contains(string(e.Data), `"open"`) {
		t.Errorf("saving without access left %s: %v", e.Data, err)
	}
}
