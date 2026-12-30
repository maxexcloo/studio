package review

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/models"
)

func TestCardsLeaveWhatDreamSetAsideToDiscards(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	if err := db.Models.ReplaceLibraryNames(ctx, []models.LibraryName{
		{Kind: "model", Alias: "flux-2-klein", ID: "flux-2-klein", Name: "Flux 2 Klein"},
	}); err != nil {
		t.Fatal(err)
	}
	proposals := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil },
		Scheduler: core.NewScheduler(), Proposals: &proposals})
	var readyID, setAsideID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		readyID = dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
		setAsideID = dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
		for _, id := range []int64{readyID, setAsideID} {
			if _, err := tx.Exec("UPDATE dream_cards SET format='single',members=1,source='explore' WHERE id=?", id); err != nil {
				return err
			}
			if _, err := tx.Exec("UPDATE jobs SET model='flux-2-klein' WHERE id IN (SELECT job_id FROM dream_jobs WHERE card_id=?)", id); err != nil {
				return err
			}
			if _, err := tx.Exec("UPDATE media SET model='flux-2-klein' WHERE job_id IN (SELECT job_id FROM dream_jobs WHERE card_id=?)", id); err != nil {
				return err
			}
		}
		if _, err := s.Decide(ctx, tx, a.ID, setAsideID, wire.Feedback{Action: "dislike", Reason: "glitch"}); err != nil {
			return err
		}
		_, err := tx.Exec("UPDATE dream_cards SET decided_by='dream' WHERE id=?", setAsideID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	fetch := func(query string) wire.CardPage {
		t.Helper()
		w := httptest.NewRecorder()
		plugin.Handle(s.deck.Cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards?"+query, nil), a)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /cards?%s: %d %s", query, w.Code, w.Body.String())
		}
		var p wire.CardPage
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	ready := fetch("")
	if ready.Total != 1 || len(ready.Cards) != 1 || ready.Cards[0].ID != readyID {
		t.Fatalf("default deck should hold only ready cards: %+v", ready)
	}
	if ready.Facets == nil || ready.Facets.ModelNames["flux-2-klein"] != "Flux 2 Klein" {
		t.Fatalf("facets should report model display names: %+v", ready.Facets)
	}
	if ready.Cards[0].Jobs[0].ModelName != "Flux 2 Klein" {
		t.Fatalf("job modelName should resolve display name: %+v", ready.Cards[0].Jobs[0])
	}
	past, err := s.deck.Past(ctx, a, deck.PastQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(past.Results) != 1 || past.Results[0].Reason != "glitch" || !past.Results[0].Hidden {
		t.Fatalf("Discards should list what Dream set aside with why: %+v", past)
	}
	if _, err := s.AcceptDiscard(ctx, a, wire.Named{ID: past.Results[0].MediaID}); err != nil {
		t.Fatalf("accepting what Dream set aside failed: %v", err)
	}
	if past, err = s.deck.Past(ctx, a, deck.PastQuery{}); err != nil || len(past.Results) != 0 {
		t.Fatalf("an accepted result should leave Discards: %+v %v", past, err)
	}
}
