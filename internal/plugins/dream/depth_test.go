package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func TestVerdictChoices(t *testing.T) {
	t.Parallel()
	ids := []int64{1, 2, 3}
	for _, test := range []struct {
		vote feedback
		want map[int64]string
	}{
		{feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "like", 3: "pass"}}, map[int64]string{1: "keep", 2: "like", 3: "pass"}},
		{feedback{Action: "winner", WinnerID: 2}, map[int64]string{1: "pass", 2: "keep", 3: "pass"}},
		{feedback{Action: "dislike", Reason: "similar"}, map[int64]string{1: "pass", 2: "pass", 3: "pass"}},
	} {
		got, err := test.vote.choose(ids)
		if err != nil {
			t.Fatal(err)
		}
		for id, verdict := range test.want {
			if got[id].verdict != verdict {
				t.Errorf("%+v: member %d is %s, want %s", test.vote, id, got[id].verdict, verdict)
			}
		}
		if test.vote.Reason == "similar" && got[1].weight != 0 {
			t.Error("a Too Similar pass should not weigh on taste")
		}
	}
	for _, test := range []struct {
		vote   feedback
		weight float64
	}{
		{feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "pass", 3: "pass"}}, 0},
		{feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "pass", 3: "pass"}, Reason: "taste"}, passWeight / 3},
		{feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "dislike", 3: "pass"}}, passWeight / 3},
		{feedback{Action: "neither", Reason: "glitch"}, 0},
		{feedback{Action: "neither"}, -1.0 / 3},
	} {
		got, err := test.vote.choose(ids)
		if err != nil {
			t.Fatal(err)
		}
		if math.Abs(got[2].weight-test.weight) > 1e-9 {
			t.Errorf("%+v: a passed member weighs %v, want %v", test.vote, got[2].weight, test.weight)
		}
	}
	for _, bad := range []feedback{
		{Action: "members", Members: map[int64]string{1: "keep"}},
		{Action: "members", Members: map[int64]string{1: "keep", 2: "keep", 9: "keep"}},
		{Action: "members", Members: map[int64]string{1: "keep", 2: "keep", 3: "maybe"}},
		{Action: "keep", Reason: "taste"},
		{Action: "dislike", Reason: "bored"},
		{Action: "winner", WinnerID: 9},
	} {
		if _, err := bad.choose(ids); err == nil {
			t.Errorf("%+v should be refused", bad)
		}
	}
}

func TestDeckMixAndTurns(t *testing.T) {
	t.Parallel()
	p := personal{MixNew: 40, MixComparisons: 30, MixExisting: 30}
	if order := deckOrder(map[string]int{}, "image", p); strings.Join(order, ",") != "new,comparison,existing" {
		t.Fatalf("an empty deck starts with the largest share: %v", order)
	}
	if order := deckOrder(map[string]int{"new": 8, "comparison": 1, "existing": 1}, "image", p); order[0] == "new" {
		t.Fatalf("the share furthest behind goes first: %v", order)
	}
	// Videos scale comparisons down so 1 comparison in 10 cards already satisfies their share.
	if order := deckOrder(map[string]int{"new": 4, "comparison": 1, "existing": 4}, "video", p); order[0] == "comparison" {
		t.Fatalf("video comparisons should not lead once at ~10%% share: %v", order)
	}
	if order := deckOrder(map[string]int{}, "image", personal{MixExisting: 100}); strings.Join(order, ",") != "existing" {
		t.Fatalf("sources at zero are off: %v", order)
	}
	if order := deckOrder(map[string]int{}, "video", personal{MixComparisons: 100}); strings.Join(order, ",") != "comparison" {
		t.Fatalf("100%% comparison stays enabled for video: %v", order)
	}
	turns := 0
	for n := range 100 {
		if turn(n, .25) {
			turns++
		}
	}
	if turns != 25 {
		t.Fatalf("a quarter share should take 25 of 100 turns, took %d", turns)
	}
	// Sides follow the model's grid: 16 unless its card says otherwise, 32 for Qwen-Image.
	params := map[string]any{"size": "1024x1024"}
	applyLimits(params, project{Constraints: constraints{Aspects: []string{"landscape"}}}, "image", true, 0, queue.Capabilities{SizeMultiple: 32})
	if params["size"] != "1248x832" {
		t.Fatalf("landscape size on a 32 grid: %v", params["size"])
	}
	// A request naming no size keeps the model's own canvas, not a megapixel.
	params = map[string]any{}
	applyLimits(params, project{Constraints: constraints{Aspects: []string{"square"}}}, "image", true, 0, queue.Capabilities{DefaultSize: "1536x1536"})
	if params["size"] != "1536x1536" {
		t.Fatalf("square size at the model's own canvas: %v", params["size"])
	}
}

func TestRuleProposals(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var proposals []proposal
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

func TestVaryProposalForResultsThatLookAlike(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	proposals, reviews := newScheduler(), newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), Publish: func(int64, string, any) error { return nil }, scheduler: newScheduler(), Enabled: func(string) bool { return false }, proposals: &proposals, reviews: &reviews}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, name := range []string{"Tide", "Dunes"} {
			var project int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
				VALUES (?,?,'a rising tide','','',1) RETURNING id`, a.ID, name).Scan(&project); err != nil {
				return err
			}
			for i := range 2 * sameWindow {
				// Each of Dunes' results looks like no other, as did Tide's until its latest, which
				// share a direction: alike at a likeness near 0.6, well under a fixed bar such as 0.9,
				// but far above the project's own earlier spread.
				vector := make([]float32, 2*sameWindow+1)
				vector[i] = 1
				if name == "Tide" && i >= sameWindow {
					// Unit length, like stored vectors: each pair's likeness is 1.44/2.44.
					vector[i], vector[2*sameWindow] = float32(1/math.Sqrt(2.44)), float32(1.2/math.Sqrt(2.44))
				}
				var card int64
				if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,project_id)
					VALUES (?,'single','image','decided','tide','x',0,?) RETURNING id`, a.ID, project).Scan(&card); err != nil {
					return err
				}
				// The earlier results were passed, so liking alone proposes no more turns.
				choice := "like"
				if i < sameWindow {
					choice = "pass"
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)`, card, mediaRow(t, tx, a.ID, vector), choice); err != nil {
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
	if len(made) != 1 || made[0].Title != "Vary Tide" || made[0].Kind != "pacing" || len(made[0].Evidence) != sameShown ||
		made[0].Draft.Brief.Description != "a rising tide\n"+variety {
		t.Fatalf("only Tide's alike results should propose varying it: %+v", made)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequestWithContext(ctx, "PUT", "/", strings.NewReader(`{"action":"accept"}`))
	r.SetPathValue("id", strconv.FormatInt(made[0].ID, 10))
	if plugin.Handle(s.decideProposal).Serve(w, r, a); w.Code != 200 {
		t.Fatalf("accepting Vary: %d %s", w.Code, w.Body)
	}
	err = db.Read(ctx, func(tx *sql.Tx) error {
		p, err := getProject(ctx, tx, a.ID, *made[0].ProjectID)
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
	// Undo leaves the suggestion waiting and still acceptable, until the project changes under it.
	for _, decide := range []func(http.ResponseWriter, *http.Request, store.Account){plugin.Handle(s.undoProposal).Serve, plugin.Handle(s.decideProposal).Serve, plugin.Handle(s.undoProposal).Serve} {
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
	var current project
	err = db.Read(ctx, func(tx *sql.Tx) (err error) {
		current, err = getProject(ctx, tx, a.ID, *made[0].ProjectID)
		return err
	})
	if err != nil || waiting() != 1 {
		t.Fatalf("the undone suggestion should wait again: %d, %v", waiting(), err)
	}
	edit := current.input()
	edit.Favoured, edit.Version = true, current.Version
	if _, err := s.storeProject(ctx, a.ID, current.ID, edit, change{by: "you"}); err != nil {
		t.Fatal(err)
	}
	if waiting() != 0 {
		t.Error("a suggestion for a project edited since can't be accepted, so should go")
	}
}

func TestProjectLimits(t *testing.T) {
	t.Parallel()
	f := func(v float64) *float64 { return &v }
	yes := true
	for _, test := range []struct {
		name   string
		c      constraints
		kind   string
		params map[string]any
		key    string
		want   any
	}{
		{"steps clamp", constraints{Ranges: map[string]span{"steps": {Max: f(4)}}}, "image", map[string]any{"num_inference_steps": 30.0}, "num_inference_steps", 4.0},
		{"steps set", constraints{Ranges: map[string]span{"steps": {Min: f(8), Max: f(12)}}}, "image", map[string]any{}, "num_inference_steps", 10.0},
		{"cfg set", constraints{Ranges: map[string]span{"cfg": {Min: f(3.5)}}}, "image", map[string]any{}, "guidance_scale", 3.5},
		{"seconds clamp", constraints{Ranges: map[string]span{"seconds": {Max: f(5)}}}, "video", map[string]any{"seconds": "8"}, "seconds", "5"},
		{"seconds set", constraints{Ranges: map[string]span{"seconds": {Min: f(6)}}}, "video", map[string]any{}, "seconds", "6"},
		{"seconds skip images", constraints{Ranges: map[string]span{"seconds": {Min: f(6)}}}, "image", map[string]any{}, "seconds", nil},
		{"count stays", constraints{Ranges: map[string]span{"count": {Min: f(3)}}}, "image", map[string]any{"n": 1.0}, "n", 1.0},
		{"transparent", constraints{Transparent: &yes}, "image", map[string]any{}, "background", "transparent"},
		{"resolution", constraints{Resolutions: sizes{Image: []string{"640x480"}, Video: []string{"848x480"}}}, "image", map[string]any{"size": "1024x1024"}, "size", "640x480"},
		{"video resolution", constraints{Resolutions: sizes{Image: []string{"640x480"}, Video: []string{"848x480"}}}, "video", map[string]any{"size": "1280x720"}, "size", "848x480"},
		{"image resolutions skip videos", constraints{Resolutions: sizes{Image: []string{"640x480"}}}, "video", map[string]any{"size": "1280x720"}, "size", "1280x720"},
		{"aspect", constraints{Aspects: []string{"portrait"}}, "image", map[string]any{"size": "1024x1024"}, "size", "832x1248"},
		{"no loras", constraints{NoLoRAs: true}, "image", map[string]any{"loras": []any{map[string]any{"name": "a"}}}, "loras", nil},
		{"allowed loras", constraints{LoRAs: []string{"b"}}, "image", map[string]any{"loras": []any{map[string]any{"name": "a"}, map[string]any{"name": "b"}}}, "loras",
			[]any{map[string]any{"name": "b"}}},
	} {
		applyLimits(test.params, project{Constraints: test.c}, test.kind, true, 0, queue.Capabilities{})
		got, _ := json.Marshal(test.params[test.key])
		want, _ := json.Marshal(test.want)
		if string(got) != string(want) {
			t.Errorf("%s: %s is %s, want %s", test.name, test.key, got, want)
		}
	}
	params := map[string]any{}
	applyLimits(params, project{Brief: brief{LoRAs: []string{"fav"}}}, "image", true, 0, queue.Capabilities{})
	if got, _ := json.Marshal(params["loras"]); string(got) != `[{"name":"fav","weight":1}]` {
		t.Errorf("a favourite LoRA should join a request without one: %s", got)
	}
	if n := countWithin(1, constraints{Ranges: map[string]span{"count": {Min: f(2), Max: f(3)}}}); n != 2 {
		t.Errorf("variations should keep to the count range: %d", n)
	}
}

func TestComparisonAxesKeepToProjectLimits(t *testing.T) {
	t.Parallel()
	f := func(v float64) *float64 { return &v }
	source := base{model: "a", params: map[string]any{"num_inference_steps": 30.0, "guidance_scale": 5.0,
		"loras": []any{map[string]any{"name": "ink", "weight": 1.0}}}}
	names := func(axes []axis) []string {
		var out []string
		for _, x := range axes {
			out = append(out, x.name)
		}
		return out
	}
	all := comparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"ink", "glow"}, "b": {"ink"}}, nil, learnt{}, seeded())
	if got := strings.Join(names(all), ","); got != "model,lora,strength,cfg" {
		t.Fatalf("every axis should be offered without limits: %s", got)
	}
	limited := comparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"ink", "glow"}}, &project{Constraints: constraints{
		Models: []string{"a"}, NoLoRAs: true, Ranges: map[string]span{"steps": {Min: f(30), Max: f(30)}, "cfg": {Max: f(4)}},
	}}, learnt{}, seeded())
	if got := strings.Join(names(limited), ","); got != "cfg" {
		t.Fatalf("limits should drop the model and LoRA axes: %s", got)
	}
	for _, s := range limited[0].sides {
		if s.Params["guidance_scale"].(float64) > 4 {
			t.Fatalf("a side broke the guidance limit: %+v", s)
		}
	}
	if comparisonAxes(source, []string{"b"}, nil, nil, learnt{}, seeded()) != nil {
		t.Fatal("a base whose model is not allowed cannot be compared")
	}
}

func TestRemasterTargets(t *testing.T) {
	t.Parallel()
	quality := shape{rank: 3, width: 832, height: 480}
	fast := shape{rank: 1, width: 1280, height: 720}
	if !quality.remasters(fast, true, 832, 480) {
		t.Error("a stronger tier at the same frame remasters")
	}
	if fast.remasters(quality, true, 832, 480) {
		t.Error("a weaker tier never remasters, even larger")
	}
	if !fast.remasters(shape{rank: 1}, true, 832, 480) || fast.remasters(shape{rank: 1}, true, 1200, 700) {
		t.Error("the same tier remasters only at 1.25 times the pixels")
	}
}

func TestPreferencesFromComparisons(t *testing.T) {
	t.Parallel()
	scores := map[string]float64{"lora:glow": 1, "strength:glow@0.8": .5, "steps:a:20": .4, "model:b": 2}
	params := map[string]any{}
	prefer(params, "a", []string{"glow"}, learnt{scores: scores}, 0, mix{}, seeded())
	if got, _ := json.Marshal(params); string(got) != `{"loras":[{"name":"glow","weight":0.8}]}` {
		t.Fatalf("learnt preferences should shape the request, never its steps: %s", got)
	}
	scores["lora:ink"] = .5
	params = map[string]any{}
	prefer(params, "a", []string{"glow", "ink"}, learnt{scores: scores}, 0, mix{used: map[string]int{"lora:glow": 20}, images: 20}, seeded())
	if got := names(stackOf(params["loras"])); len(got) != 1 || got[0] != "ink" {
		t.Fatalf("a favoured LoRA making most of the latest images should give way: %v", got)
	}
}

func TestTurnShares(t *testing.T) {
	t.Parallel()
	good, poor := 9.0, 2.0
	shares := turnShares([]project{
		{ID: 1, Enabled: true, Stats: projectStats{Kept: 9, Discarded: 1, Review: &good}},
		{ID: 2, Enabled: true, Stats: projectStats{Kept: 1, Discarded: 9, Review: &poor}},
		{ID: 3, Enabled: true, Favoured: true},
		{ID: 4, Enabled: false},
	})
	if shares[4] != 0 || shares[1] <= shares[2] || shares[2] < turnFloor/3 {
		t.Fatalf("shares should follow results, keep a floor and skip paused projects: %v", shares)
	}
	if total := shares[1] + shares[2] + shares[3]; math.Abs(total-1) > 1e-9 {
		t.Fatalf("shares should add up to every project turn: %v", total)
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
			review, note = "reviewed", "Hands are wrong"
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
	db, a := dreamStore(t)
	var published []proposalChange
	proposals, reviews := newScheduler(), newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), Publish: func(_ int64, event string, value any) error {
		if p, ok := value.(proposalChange); ok && event == proposalChanged.Name() {
			published = append(published, p)
		}
		return nil
	}, Enabled: func(string) bool { return false }, proposals: &proposals, reviews: &reviews}
	suggest := func() (int, string, []proposal) {
		w := httptest.NewRecorder()
		plugin.Handle(s.suggest).Serve(w, httptest.NewRequestWithContext(ctx, "POST", "/inbox/suggest", nil), a)
		var reply struct{ Proposals []proposal }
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
	if err := s.proposalStep(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if at, ok := proposals.waiting[a.ID]; !ok || time.Until(at) < batchGap-time.Minute {
		t.Fatalf("the worker should defer its batch after Suggest Now: %v", at)
	}
	s.batching.Store(a.ID, struct{}{})
	if err := s.proposalStep(ctx, a.ID); !errors.Is(err, errRetry) {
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
	write(`UPDATE dream_proposals SET created_at=? WHERE status='pending'`, time.Now().Add(-staleAfter-time.Minute).UnixMilli())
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
	s, a, sent := fakeChat(t, "resident", `{"field":"avoid","text":"boats","why":"They keep appearing"}`, "I'm sorry, but I can't help with that request.")
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	proposals := newScheduler()
	s.proposals, s.Enabled, s.Publish = &proposals, func(string) bool { return false }, func(int64, string, any) error { return nil }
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
				card := comparisonCard(t, tx, a.ID, "decided", "", 0, nil)
				if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET project_id=? WHERE id=?", project, card); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,ai_score,ai_note) VALUES (?,?,1,'a boat')", card, mediaRow(t, tx, a.ID, nil)); err != nil {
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
	if err := s.proposalStep(ctx, a.ID); err != nil || len(*sent) != 0 {
		t.Fatalf("a full Inbox asked the text model %d times: %v", len(*sent), err)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_proposals SET status='dismissed'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.proposalStep(ctx, a.ID); err != nil || len(*sent) != 2 || count("pending") != 1 {
		t.Fatalf("the edit written before the refusal should be suggested: %d asked, %d waiting, %v", len(*sent), count("pending"), err)
	}
}

// newDreamStore is a store with Dream's tables and the Taste tables they build on.
var newDreamStore = templateStore(func(ctx context.Context, db *store.Store) error {
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "CREATE TABLE taste_ratings(id INTEGER PRIMARY KEY); CREATE TABLE taste_profiles(account_id INTEGER PRIMARY KEY,value TEXT)")
		return err
	}); err != nil {
		return err
	}
	migrations, _ := fs.Sub(schema, "migrations")
	return db.MigratePlugin(ctx, "dream", migrations)
})

func dreamStore(t *testing.T) (*store.Store, store.Account) {
	t.Helper()
	db := newDreamStore(t)
	a, err := db.SignIn(t.Context(), "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, a
}

func TestReviewsBackOffAndProposalsReArm(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	proposals, reviews := newScheduler(), newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), Enabled: func(string) bool { return false }, proposals: &proposals, reviews: &reviews}
	var card, media int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1,1,0,'image/png','reef','m',0) RETURNING id`, a.ID).Scan(&media); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at)
			VALUES (?,'single','image','ready','reef','x',0) RETURNING id`, a.ID).Scan(&card); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_inbox_runs VALUES (?,0,?)`, a.ID, time.Now().Add(time.Hour).UnixMilli())
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	for range reviewAttempts {
		if err := s.reviewFailed(ctx, a.ID, card, media); err != nil {
			t.Fatal(err)
		}
	}
	var attempts int
	var due int64
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT ai_attempts,ai_due FROM dream_members WHERE card_id=?", card).Scan(&attempts, &due)
	}); err != nil {
		t.Fatal(err)
	}
	if attempts != reviewAttempts || time.Until(time.UnixMilli(due)) < 4*time.Minute {
		t.Fatalf("a failing review should back off and be set aside: %d attempts, due in %v", attempts, time.Until(time.UnixMilli(due)))
	}
	if err := s.proposalStartup(ctx); err != nil {
		t.Fatal(err)
	}
	if at, ok := proposals.waiting[a.ID]; !ok || time.Until(at) < 50*time.Minute {
		t.Fatalf("a deferred proposal batch should be re-armed on startup: %v", at)
	}
}

func TestProjectThemesGiveTheWriterAndTheVideoModelTheirLines(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	b := builder{s: &service{Store: db, Taste: tasted(db, nil)}, ctx: ctx}
	themes, err := library.Templates(ctx, db, b.account, "animate")
	if err != nil {
		t.Fatal(err)
	}
	for _, theme := range themes {
		if theme.Modifier {
			continue // A modifier adjusts a theme and has no video line of its own.
		}
		// Pick for Me reads the same in every folder, so only its ID finds it.
		names := []string{theme.ID, theme.Instruction}
		if theme.Pick {
			names = names[:1]
		}
		direction, err := theme.Direction(ctx, db, b.account, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, stored := range names {
			if found, err := b.theme(stored); err != nil || found.Video != theme.Video || found.Video == "" || found.Instruction != direction {
				t.Fatalf("theme %s: %+v %v", theme.ID, found, err)
			}
		}
	}
	if found, err := b.theme("animate:retired"); err != nil || found.Instruction != "" {
		t.Fatalf("a retired theme should leave the project without one: %+v %v", found, err)
	}
	if found, _ := b.theme("Write something lively."); found.Instruction != "Write something lively." || found.Video != "" {
		t.Fatalf("an unknown theme should reach only the writer: %+v", found)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'styles','slow-mo','Slow Motion','','{"kind":"animate","instruction":"Play it in slow motion.","modifier":true}',0,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, stored := range []string{"slow-mo", "Play it in slow motion."} {
		if found, err := b.theme(stored); err != nil || found.Instruction != "" || found.Video != "" {
			t.Fatalf("a modifier is no project theme: %+v %v", found, err)
		}
	}
}

// A result reported by an account that never used Dream starts no batch of suggestions.
func TestNoSuggestionsForAnAccountWithoutDream(t *testing.T) {
	t.Parallel()
	db, a := dreamStore(t)
	proposals := newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), Enabled: func(string) bool { return false }, proposals: &proposals}
	if err := s.proposalStep(t.Context(), a.ID); err != nil {
		t.Fatal(err)
	}
	var ran bool
	if err := db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT EXISTS(SELECT 1 FROM dream_inbox_runs)").Scan(&ran)
	}); err != nil || ran {
		t.Fatalf("ran %v, %v", ran, err)
	}
}
