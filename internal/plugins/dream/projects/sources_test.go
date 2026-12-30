package projects

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store"
)

// A LoRA added to a project joins its preferred LoRAs; a picture added becomes what its ideas start
// from; removing a source keeps what it brought.
func TestSourcesJoinTheProject(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	s := New(&core.Service{Store: db, Enabled: func(string) bool { return true }, Core: dreamtest.Tasted(db, nil), Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	recordLoRA(t, db, "coral-v2")
	var p wire.Project
	var media int64
	err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		input := wire.ProjectInput{Name: "Reef", Enabled: true, Brief: wire.Brief{Description: "a moonlit reef"}}
		if p, err = WriteProject(ctx, tx, a.ID, 0, input, Change{By: "you"}); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1,1,0,'image/png','glowing coral at dusk','m',0) RETURNING id`, a.ID).Scan(&media)
	})
	if err != nil {
		t.Fatal(err)
	}
	id := strconv.FormatInt(p.ID, 10)
	add := func(body string) wire.Source {
		t.Helper()
		r := httptest.NewRequestWithContext(ctx, "POST", "/", strings.NewReader(body))
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		plugin.HandleStatus(http.StatusCreated, s.AddSource).Serve(w, r, a)
		var out wire.Source
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("add %s: %d %s", body, w.Code, w.Body)
		}
		return out
	}
	lora := add(`{"kind":"lora","site":"civitai","title":"Coral","name":"coral-v2"}`)
	add(`{"kind":"image","site":"civitai","title":"Dusk","media":[` + strconv.FormatInt(media, 10) + `]}`)
	add(`{"kind":"lora","site":"civitai","title":"Kelp","name":"kelp"}`)
	// Each is tried as the project's: the first LoRA at two strengths, the picture from its recipe,
	// and the second LoRA at two strengths and against the first.
	tried := func() []string {
		t.Helper()
		var out []string
		_ = db.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT source || ' ' || subject FROM dream_cards WHERE project_id=? AND status='pending' ORDER BY id`, p.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var line string
				_ = rows.Scan(&line)
				out = append(out, line)
			}
			return rows.Err()
		})
		return out
	}
	// Kelp is still downloading, so it waits until its record lands.
	want := []string{"comparison strength:coral-v2", "revisit "}
	if got := tried(); !slices.Equal(got, want) {
		t.Errorf("tried %q, want %q", got, want)
	}
	recordLoRA(t, db, "kelp")
	if err := s.TryLanded(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	want = append(want, "comparison strength:kelp", "comparison lora:kelp")
	if got := tried(); !slices.Equal(got, want) {
		t.Errorf("tried %q once it landed, want %q", got, want)
	}
	var lines []string
	err = db.Read(ctx, func(tx *sql.Tx) (err error) {
		if p, err = GetProject(ctx, tx, a.ID, p.ID); err != nil {
			return err
		}
		lines, err = SourceLines(ctx, tx, a.ID, p.ID)
		return err
	})
	if err != nil || !slices.Equal(p.Brief.LoRAs, []string{"coral-v2", "kelp"}) || lora.Note != "Joined the project's LoRAs" {
		t.Fatalf("the LoRA should join the project's: %+v %+v %v", p.Brief, lora, err)
	}
	if !slices.Equal(lines, []string{"Dusk: glowing coral at dusk"}) {
		t.Errorf("the picture's prompt should reach the writer: %q", lines)
	}
	r := httptest.NewRequestWithContext(ctx, "DELETE", "/", nil)
	r.SetPathValue("id", id)
	r.SetPathValue("source", strconv.FormatInt(lora.ID, 10))
	w := httptest.NewRecorder()
	plugin.Handle(s.RemoveSource).Serve(w, r, a)
	if w.Code != 204 {
		t.Fatalf("remove: %d %s", w.Code, w.Body)
	}
	_ = db.Read(ctx, func(tx *sql.Tx) (err error) { p, err = GetProject(ctx, tx, a.ID, p.ID); return err })
	if !slices.Equal(p.Brief.LoRAs, []string{"coral-v2", "kelp"}) {
		t.Errorf("removing a source should keep what it brought: %+v", p.Brief)
	}
}

// With Add & Try by Itself off, a source is added and nothing is tried.
func TestSourcesWaitWithTryingOff(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	s := New(&core.Service{Store: db, Enabled: func(string) bool { return true }, Core: dreamtest.Tasted(db, nil), Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	var p wire.Project
	err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		input := wire.ProjectInput{Name: "Reef", Enabled: true, TryOff: true, Brief: wire.Brief{Description: "a moonlit reef"}}
		p, err = WriteProject(ctx, tx, a.ID, 0, input, Change{By: "you"})
		return err
	})
	if err != nil || !p.TryOff {
		t.Fatalf("the project should keep its switch: %+v %v", p, err)
	}
	r := httptest.NewRequestWithContext(ctx, "POST", "/", strings.NewReader(`{"kind":"lora","site":"civitai","title":"Coral","name":"coral-v2"}`))
	r.SetPathValue("id", strconv.FormatInt(p.ID, 10))
	w := httptest.NewRecorder()
	plugin.HandleStatus(http.StatusCreated, s.AddSource).Serve(w, r, a)
	var cards int
	_ = db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_cards WHERE project_id=?", p.ID).Scan(&cards)
	})
	if w.Code != 201 || cards != 0 {
		t.Errorf("nothing should be tried: %d %s, %d cards", w.Code, w.Body, cards)
	}
}

func recordLoRA(t *testing.T, db *store.Store, id string) {
	t.Helper()
	if err := records.Import(t.Context(), db, []records.Entry{{Kind: "loras", ID: id, Name: id, Data: []byte(`{}`)}}); err != nil {
		t.Fatal(err)
	}
}
