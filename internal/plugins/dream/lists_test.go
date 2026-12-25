package dream

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
)

func decoded[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("%v: %s", err, w.Body)
	}
	return out
}

func TestIdeaListsEdit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	s := &service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}}
	edit := func(method, list, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(ctx, method, "/", strings.NewReader(body))
		r.SetPathValue("list", list)
		w := httptest.NewRecorder()
		if method == "DELETE" {
			s.resetList(w, r, a)
		} else {
			s.editList(w, r, a)
		}
		return w
	}
	kept := func() (n int) {
		if err := db.Read(ctx, func(tx *sql.Tx) error { return tx.QueryRow("SELECT count(*) FROM dream_idea_lists").Scan(&n) }); err != nil {
			t.Fatal(err)
		}
		return n
	}
	shipped := prompts.Settings.Values
	got := decoded[ideaList](t, edit("PUT", "setting", `{"add":["  a tram depot  at dawn ","A Tram Depot at Dawn"],"remove":["`+shipped[0]+`"]}`))
	if want := append(slices.Clone(shipped[1:]), "a tram depot at dawn"); !got.Changed || !slices.Equal(got.Entries, want) {
		t.Errorf("a list should take what is added and drop what is removed: %+v", got)
	}
	// Putting back what was shipped keeps nothing of the account's own.
	all, _ := json.Marshal(map[string]any{"entries": shipped})
	if got := decoded[ideaList](t, edit("PUT", "setting", string(all))); got.Changed || kept() != 0 {
		t.Errorf("a list equal to the shipped one should not be stored: %+v", got)
	}
	edit("PUT", "setting", `{"entries":[]}`)
	if got := decoded[ideaList](t, edit("DELETE", "setting", "")); got.Changed || !slices.Equal(got.Entries, shipped) || kept() != 0 {
		t.Errorf("Use Default should put the shipped list back: %+v", got)
	}
	for body, code := range map[string]int{`{"add":["` + strings.Repeat("x", maxEntry+1) + `"]}`: 400, `{"add":["a teen, a seductive pose"]}`: 422} {
		if w := edit("PUT", "subject", body); w.Code != code {
			t.Errorf("%.40s: %d %s", body, w.Code, w.Body)
		}
	}
	if w := edit("PUT", "weather", `{"add":["rain"]}`); w.Code != 404 || kept() != 0 {
		t.Errorf("an unknown list: %d %s", w.Code, w.Body)
	}
}

func TestIdeasDrawFromTheAccountsLists(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for list, entries := range map[string]string{"mood": `[]`, "expression": `[]`, "gaze": `["looking down a well"]`, "subject": `["a teen at a kiln","a potter"]`} {
			if _, err := tx.Exec("INSERT INTO dream_idea_lists VALUES (?,?,?)", a.ID, list, entries); err != nil {
				return err
			}
		}
		rng := seeded()
		for range 20 {
			l, err := drawLook(ctx, tx, a.ID, true, false, true, []string{"a seductive pose"}, rng)
			if err != nil {
				return err
			}
			if l.Mood != "" || l.Expression != "" || l.Gaze != "looking down a well" || l.Setting == "" {
				t.Fatalf("an empty list should draw nothing and a changed one its own entries: %+v", l)
			}
			if l.Subject != "a potter" {
				t.Fatalf("an entry Studio refuses beside the idea's texts was drawn: %+v", l)
			}
			text := writing{kind: "image", look: l}.messages("")[1].Content
			if !strings.Contains(text, "an expression that suits the moment, looking down a well") {
				t.Fatalf("a gaze should be asked for without an expression: %s", text)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
