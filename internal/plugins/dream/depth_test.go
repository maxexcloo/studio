package dream

import (
	"context"
	"database/sql"
	"io/fs"
	"math"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

func TestVerdictChoices(t *testing.T) {
	ids := []int64{1, 2, 3}
	for _, test := range []struct {
		vote feedback
		want map[int64]string
	}{
		{feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "like", 3: "pass"}}, map[int64]string{1: "keep", 2: "like", 3: "pass"}},
		{feedback{Action: "winner", WinnerID: 2}, map[int64]string{1: "pass", 2: "keep", 3: "pass"}},
		{feedback{Action: "pass", Reason: "similar"}, map[int64]string{1: "pass", 2: "pass", 3: "pass"}},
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
		{Action: "keep", Reason: "taste"},
		{Action: "pass", Reason: "bored"},
		{Action: "winner", WinnerID: 9},
	} {
		if _, err := bad.choose(ids); err == nil {
			t.Errorf("%+v should be refused", bad)
		}
	}
}

func TestDeckMixAndTurns(t *testing.T) {
	p := personal{MixNew: 40, MixComparisons: 30, MixExisting: 30}
	if order := deckOrder(map[string]int{}, p); strings.Join(order, ",") != "new,comparison,existing" {
		t.Fatalf("an empty deck starts with the largest share: %v", order)
	}
	if order := deckOrder(map[string]int{"new": 8, "comparison": 1, "existing": 1}, p); order[0] == "new" {
		t.Fatalf("the share furthest behind goes first: %v", order)
	}
	if order := deckOrder(map[string]int{}, personal{MixExisting: 100}); strings.Join(order, ",") != "existing" {
		t.Fatalf("sources at zero are off: %v", order)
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
	if got := aspectSize(1024*1024, "landscape"); got != "1248x848" {
		t.Fatalf("landscape size: %s", got)
	}
}

func TestRuleProposals(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	migrations, _ := fs.Sub(schema, "migrations")
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "CREATE TABLE taste_ratings(id INTEGER PRIMARY KEY)")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", migrations); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	var proposals []proposal
	err = db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		var project int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
			VALUES (?,'Reef','a moonlit reef','','boats',1) RETURNING id`, a.ID).Scan(&project); err != nil {
			return err
		}
		for i := range judgedLeast {
			var media, card int64
			review, note := "pending", ""
			if i < issueLeast {
				review, note = "reported", "Hands are wrong"
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,review,review_note)
				VALUES (?,'image','x',1,1,0,'image/png','reef','m','{}','',?,?,?) RETURNING id`, a.ID, now, review, note).Scan(&media); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at,project_id)
				VALUES (?,'single','image','decided','reef','x',?,?,?) RETURNING id`, a.ID, now, now, project).Scan(&card); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)`, card, media,
				map[bool]string{true: "keep", false: "pass"}[i == 0]); err != nil {
				return err
			}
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
	if proposals[0].Kind != "pacing" || proposals[0].Draft.Enabled || proposals[0].Title != "Pause Reef" {
		t.Errorf("a project keeping 1 of 12 should be proposed for a pause: %+v", proposals[0])
	}
	if p := proposals[1]; p.Kind != "brief" || p.Draft.Brief.Avoid != "boats, malformed hands" || len(p.Evidence) != issueLeast {
		t.Errorf("three hand reports should propose avoiding them: %+v", p)
	}
}
