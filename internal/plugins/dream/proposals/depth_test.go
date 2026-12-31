package proposals

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestRuleProposals(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var proposals []wire.Proposal
	var err error
	err = db.Write(ctx, func(tx *sql.Tx) error {
		if err := seedReef(ctx, tx, a.ID, issueLeast); err != nil {
			return err
		}
		proposals, err = ruleProposals(ctx, tx, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(proposals) != 2 {
		t.Fatalf("expected a pause and an Avoid edit: %+v", proposals)
	}
	if proposals[0].Kind != "pacing" || proposals[0].Draft.Enabled || proposals[0].Title != "Disable Reef" || len(proposals[0].Evidence) != 6 {
		t.Errorf("a project liked in 1 of 12 should be proposed for a pause: %+v", proposals[0])
	}
	if p := proposals[1]; p.Kind != "brief" || p.Draft.Brief.Avoid != "boats, malformed hands" || len(p.Evidence) != issueLeast {
		t.Errorf("three hand reports should propose avoiding them: %+v", p)
	}
}

// A report counts for the kinds it names, never for words that only hold one.
func TestAReportNamesItsKinds(t *testing.T) {
	t.Parallel()
	for report, want := range map[string][]string{
		"Face, Hands":                     {"Face", "Hands"},
		"wrong subject":                   {"Wrong Subject"},
		"Hands: six fingers; Text: blur":  {"Hands", "Text"},
		"The wall's texture is flat":      nil,
		"The surface looks wet":           nil,
		"The hands are fine but it's dim": nil,
	} {
		var got []string
		for _, issue := range issues {
			if reports(report, issue.kind) {
				got = append(got, issue.kind)
			}
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q names %v, want %v", report, got, want)
		}
	}
}

func TestVaryProposalForResultsThatLookAlike(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	proposals := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Scheduler: core.NewScheduler(), Enabled: func(string) bool { return false }, Proposals: &proposals})
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, name := range []string{"Tide", "Dunes"} {
			var project int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
				VALUES (?,?,'a rising tide','','',1) RETURNING id`, a.ID, name).Scan(&project); err != nil {
				return err
			}
			for i := range 2 * learn.SameWindow {
				// Each of Dunes' results looks like no other, as did Tide's until its latest, which
				// share a direction: alike at a likeness near 0.6, well under a fixed bar such as 0.9,
				// but far above the project's own earlier spread.
				vector := make([]float32, 2*learn.SameWindow+1)
				vector[i] = 1
				if name == "Tide" && i >= learn.SameWindow {
					// Unit length, like stored vectors: each pair's likeness is 1.44/2.44.
					vector[i], vector[2*learn.SameWindow] = float32(1/math.Sqrt(2.44)), float32(1.2/math.Sqrt(2.44))
				}
				var card int64
				if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,project_id)
					VALUES (?,'single','image','decided','tide','x',0,?) RETURNING id`, a.ID, project).Scan(&card); err != nil {
					return err
				}
				// The earlier results were passed, so liking alone proposes no more turns.
				choice := "like"
				if i < learn.SameWindow {
					choice = "pass"
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)`, card, dreamtest.MediaRow(t, tx, a.ID, vector), choice); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	made, err := s.proposeBatch(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	if len(made) != 1 || made[0].Title != "Vary Tide" || made[0].Kind != "pacing" || len(made[0].Evidence) != learn.SameShown ||
		made[0].Draft.Brief.Description != "a rising tide\n"+variety {
		t.Fatalf("only Tide's alike results should propose varying it: %+v", made)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequestWithContext(ctx, "PUT", "/", strings.NewReader(`{"action":"accept"}`))
	r.SetPathValue("id", strconv.FormatInt(made[0].ID, 10))
	if plugin.Handle(s.DecideProposal).Serve(w, r, a); w.Code != 200 {
		t.Fatalf("accepting Vary: %d %s", w.Code, w.Body)
	}
	err = db.Read(ctx, func(tx *sql.Tx) error {
		p, err := projects.GetProject(ctx, tx, a.ID, *made[0].ProjectID)
		if err != nil {
			return err
		}
		if strings.Count(p.Brief.Description, variety) != 1 {
			t.Errorf("accepting should add the variety line once: %q", p.Brief.Description)
		}
		again, err := ruleProposals(ctx, tx, a.ID)
		if len(again) != 0 {
			t.Errorf("a brief that asks for variety should not be proposed it again: %+v", again)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// A brief the line doesn't fit is left alone: cut to fit, it would never hold the line, and come up again.
	if err := db.DryRun(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE dream_projects SET description=?", strings.Repeat("a", wire.MaxDescription-len(variety))); err != nil {
			return err
		}
		full, err := ruleProposals(ctx, tx, a.ID)
		if len(full) != 0 {
			t.Errorf("a full brief should not be proposed variety: %d proposals", len(full))
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// Undo leaves the suggestion waiting and still acceptable, until the project changes under it.
	for _, decide := range []func(http.ResponseWriter, *http.Request, accounts.Account){plugin.Handle(s.UndoProposal).Serve, plugin.Handle(s.DecideProposal).Serve, plugin.Handle(s.UndoProposal).Serve} {
		w, r := httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, "PUT", "/", strings.NewReader(`{"action":"accept"}`))
		r.SetPathValue("id", strconv.FormatInt(made[0].ID, 10))
		if decide(w, r, a); w.Code != 200 {
			t.Fatalf("undoing and accepting Vary again: %d %s", w.Code, w.Body)
		}
	}
	waiting := func() (n int) {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_proposals WHERE status='pending'").Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	var current wire.Project
	err = db.Read(ctx, func(tx *sql.Tx) (err error) {
		current, err = projects.GetProject(ctx, tx, a.ID, *made[0].ProjectID)
		return err
	})
	if err != nil || waiting() != 1 {
		t.Fatalf("the undone suggestion should wait again: %d, %v", waiting(), err)
	}
	edit := current.Input()
	edit.Favoured, edit.Version = true, current.Version
	if _, err := s.projects.StoreProject(ctx, a.ID, current.ID, edit, projects.Change{By: "you"}); err != nil {
		t.Fatal(err)
	}
	if waiting() != 0 {
		t.Error("a suggestion for a project edited since can't be accepted, so should go")
	}
}

// seedReef adds a project that kept 1 of its last judgedLeast results, reported reports of them
// for hands.
func seedReef(ctx context.Context, tx *sql.Tx, account int64, reports int) error {
	now := time.Now().UnixMilli()
	var project int64
	if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
		VALUES (?,'Reef','a moonlit reef','','boats',1) RETURNING id`, account).Scan(&project); err != nil {
		return err
	}
	for i := range judgedLeast {
		var media, card int64
		review, note := "pending", ""
		if i < reports {
			review, note = "reviewed", []string{"Hands", "Face, hands", "Hands: six fingers, one bent"}[i%3]
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,review,issue)
			VALUES (?,'image','x',1,1,0,'image/png','reef','m',?,?,?) RETURNING id`, account, now, review, note).Scan(&media); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at,project_id)
			VALUES (?,'single','image','decided','reef','x',?,?,?) RETURNING id`, account, now, now, project).Scan(&card); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)`, card, media,
			map[bool]string{true: "like", false: "pass"}[i == 0]); err != nil {
			return err
		}
	}
	return nil
}

func TestSuggestNow(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var published []wire.ProposalChange
	proposals := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(_ int64, event string, value any) error {
		if p, ok := value.(wire.ProposalChange); ok && event == proposalChanged.Name() {
			published = append(published, p)
		}
		return nil
	}, Enabled: func(string) bool { return false }, Proposals: &proposals})
	suggest := func() (int, string, []wire.Proposal) {
		w := httptest.NewRecorder()
		plugin.Handle(s.Suggest).Serve(w, httptest.NewRequestWithContext(ctx, "POST", "/inbox/suggest", nil), a)
		var reply struct{ Proposals []wire.Proposal }
		if w.Code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code, w.Body.String(), reply.Proposals
	}
	write := func(query string, args ...any) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, query, args...)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error { return seedReef(ctx, tx, a.ID, 0) }); err != nil {
		t.Fatal(err)
	}

	// The worker's batch holds the account, so Suggest Now waits for it rather than doubling it.
	s.batching.Store(a.ID, struct{}{})
	if code, body, _ := suggest(); code != 409 || !strings.Contains(body, "already making suggestions") {
		t.Fatalf("Suggest Now during a batch should be refused: %d %s", code, body)
	}
	s.batching.Delete(a.ID)

	code, body, made := suggest()
	if code != 200 || len(made) != 1 || made[0].Title != "Disable Reef" {
		t.Fatalf("Suggest Now should propose pausing Reef: %d %s", code, body)
	}
	if len(published) != 1 || published[0].ID != made[0].ID {
		t.Fatalf("Suggest Now should publish what it made: %+v", published)
	}
	if _, busy := s.batching.Load(a.ID); busy {
		t.Fatal("Suggest Now should release the account")
	}
	// The worker's next batch waits out the gap from Suggest Now's, and a running one makes it retry.
	if err := s.Step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if at, ok := proposals.Waiting[a.ID]; !ok || time.Until(at) < batchGap-time.Minute {
		t.Fatalf("the worker should defer its batch after Suggest Now: %v", at)
	}
	s.batching.Store(a.ID, struct{}{})
	if err := s.Step(ctx, a.ID); !errors.Is(err, core.ErrRetry) {
		t.Fatalf("the worker should retry while Suggest Now runs: %v", err)
	}
	s.batching.Delete(a.ID)

	// A waiting or snoozed proposal isn't made again; nothing new answers an empty list.
	if code, body, made := suggest(); code != 200 || made == nil || len(made) != 0 {
		t.Fatalf("a pending proposal should not be suggested again: %d %s", code, body)
	}
	write(`UPDATE dream_proposals SET status='dismissed',decided_at=? WHERE id=?`, time.Now().UnixMilli(), made[0].ID)
	if code, body, made := suggest(); code != 200 || len(made) != 0 {
		t.Fatalf("a dismissed proposal should stay snoozed: %d %s", code, body)
	}
	if len(published) != 1 {
		t.Fatalf("nothing new should be published: %+v", published)
	}

	insert := `INSERT INTO dream_proposals(account_id,body,created_at,kind,key,title,status) VALUES (?,'{}',?,'project',?,'x',?)`
	for range pendingLimit {
		write(insert, a.ID, time.Now().UnixMilli(), "", "pending")
	}
	if code, body, _ := suggest(); code != 409 || !strings.Contains(body, "already holds "+strconv.Itoa(pendingLimit)+" proposals") {
		t.Fatalf("a full Inbox should refuse Suggest Now: %d %s", code, body)
	}
	// Suggestions left a week make room for new ones.
	write(`UPDATE dream_proposals SET created_at=? WHERE status='pending'`, time.Now().Add(-projects.StaleAfter-time.Minute).UnixMilli())
	if code, body, _ := suggest(); code != 200 {
		t.Fatalf("an Inbox of stale suggestions should not refuse Suggest Now: %d %s", code, body)
	}
	write(`DELETE FROM dream_proposals WHERE key=''`)
	for i := range dailyLimit {
		write(insert, a.ID, time.Now().UnixMilli(), "fixture:"+strconv.Itoa(i), "dismissed")
	}
	if code, body, _ := suggest(); code != 429 || !strings.Contains(body, strconv.Itoa(dailyLimit)+" suggestions for today") {
		t.Fatalf("the daily limit should refuse Suggest Now: %d %s", code, body)
	}
}

// A batch with no room in the Inbox asks the text model nothing, and one whose text model fails
// part way keeps what it wrote.
func TestSuggestionsAskOnlyWithRoomAndKeepWhatWasWritten(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"field":"avoid","text":"boats","why":"They keep appearing"}`, "I'm sorry, but I can't help with that request.")
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	proposals := core.NewScheduler()
	s.Proposals, s.Enabled, s.Publish = &proposals, func(string) bool { return false }, func(int64, string, any) error { return nil }
	count := func(status string) (n int) {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_proposals WHERE status=?", status).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, name := range []string{"Reef", "Dunes"} {
			var project int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
				VALUES (?,?,'a place','','',1) RETURNING id`, a.ID, name).Scan(&project); err != nil {
				return err
			}
			for range missLeast {
				card := dreamtest.ComparisonCard(t, tx, a.ID, "decided", "", 0, nil)
				if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET project_id=? WHERE id=?", project, card); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,ai_score,ai_note) VALUES (?,?,1,'a boat')", card, dreamtest.MediaRow(t, tx, a.ID, nil)); err != nil {
					return err
				}
			}
		}
		for range pendingLimit {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_proposals(account_id,body,created_at,kind,key,title,status) VALUES (?,'{}',?,'project','','x','pending')`,
				a.ID, time.Now().UnixMilli()); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Step(ctx, a.ID); err != nil || len(*sent) != 0 {
		t.Fatalf("a full Inbox asked the text model %d times: %v", len(*sent), err)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_proposals SET status='dismissed'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Step(ctx, a.ID); err != nil || len(*sent) != 2 || count("pending") != 1 {
		t.Fatalf("the edit written before the refusal should be suggested: %d asked, %d waiting, %v", len(*sent), count("pending"), err)
	}
}

func TestProposalsReArm(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	proposals := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Enabled: func(string) bool { return false }, Proposals: &proposals})
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_inbox_runs VALUES (?,0,?)`, a.ID, time.Now().Add(time.Hour).UnixMilli())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Startup(ctx); err != nil {
		t.Fatal(err)
	}
	if at, ok := proposals.Waiting[a.ID]; !ok || time.Until(at) < 50*time.Minute {
		t.Fatalf("a deferred proposal batch should be re-armed on startup: %v", at)
	}
}

// A result reported by an account that never used Dream starts no batch of suggestions.
func TestNoSuggestionsForAnAccountWithoutDream(t *testing.T) {
	t.Parallel()
	db, a := dreamtest.DreamStore(t)
	proposals := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Enabled: func(string) bool { return false }, Proposals: &proposals})
	if err := s.Step(t.Context(), a.ID); err != nil {
		t.Fatal(err)
	}
	var ran bool
	if err := db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT EXISTS(SELECT 1 FROM dream_inbox_runs)").Scan(&ran)
	}); err != nil || ran {
		t.Fatalf("ran %v, %v", ran, err)
	}
}
