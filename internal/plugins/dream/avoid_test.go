package dream

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func avoidHats(t *testing.T, db *store.Store, account int64) {
	t.Helper()
	for i := range 3 {
		if _, err := taste.Heard(t.Context(), db, account, fmt.Sprintf("chat:c:%d", i), "no hats"); err != nil {
			t.Fatal(err)
		}
	}
}

// A card written before Taste learnt an avoidance is withdrawn instead of made.
func TestDreamWithdrawsAWaitingCardTheyNowAvoid(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := service{Store: db, Taste: tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 10,
		DreamModels: []string{radiancefake.ImageModel}, scheduler: newScheduler()}
	cards := map[string]int64{"A sailor in a wide hat": 0, "A sailor on that chat show": 0}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{"mixNew":0,"mixExisting":0,"mixComparisons":1}')`, a.ID); err != nil {
			return err
		}
		for _, prompt := range []string{"A sailor in a wide hat", "A sailor on that chat show"} {
			var id int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,provider)
				VALUES (?,'single',1,'explore','image','pending',?,'x',0,'radiance') RETURNING id`, a.ID, prompt).Scan(&id); err != nil {
				return err
			}
			cards[prompt] = id
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	avoidHats(t, db, a.ID)
	// Admission needs providers this service lacks, so only the screening is judged.
	for range 2 {
		_ = s.step(ctx, a.ID)
	}
	for prompt, withdrawn := range map[string]bool{"A sailor in a wide hat": true, "A sailor on that chat show": false} {
		var status string
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT status FROM dream_cards WHERE id=?", cards[prompt]).Scan(&status)
		}); err != nil {
			t.Fatal(err)
		}
		if (status == "withdrawn") != withdrawn {
			t.Errorf("%q is %s", prompt, status)
		}
	}
}

func TestLearntAvoidancesReachEveryDreamWriter(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	avoidHats(t, db, a.ID)
	steering, err := tasted(db, nil).Steering(ctx, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	never := steering.Phrases()
	ideas := writing{template: "x", kind: "image", model: "m", steering: steering.Lines(), excluded: never}
	if sent := ideas.messages(store.Account{}, "")[1].Content; !strings.Contains(sent, "Never include these or anything equivalent, not even negated: hats") {
		t.Errorf("the idea writer wasn't told: %s", sent)
	}
	if ideas.problem("A sailor in a wide hat.") == "" || ideas.problem("A sailor on that chat show.") != "" {
		t.Error("a written idea should be refused for a hat, and only for one")
	}
	if sent := (writing{change: "Make it night", source: "A sailor", excluded: never}).changeMessages(store.Account{}, "")[1].Content; !strings.Contains(sent, "hats") {
		t.Errorf("the change writer wasn't told: %s", sent)
	}
	job := store.Job{Request: json.RawMessage(`{"prompt":"A sailor","negative_prompt":"blurry"}`)}
	(&service{}).steerNegative(ctx, a, &job, never)
	if !strings.Contains(string(job.Request), `"blurry, hats"`) {
		t.Errorf("the negative prompt lacks the avoidance: %s", job.Request)
	}

	s, b, sent := fakeChat(t, "resident", h3Reply)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c := card{Kind: "video", Source: "explore", Prompt: "A woman runs.", Inputs: json.RawMessage(`{"model":"h3"}`), clip: clipWriting{excluded: []string{"hats", "music"}}}
	s.writeClip(ctx, b, &c, map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true}}, 8, "sometimes")
	// H3's own section labels, such as its music line, are not what the clip shows.
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "anything equivalent, not even negated: hats, music") || c.Prompt != h3Prompt {
		t.Errorf("the motion writer wasn't told, or a format label was refused: %d chats, %s", len(*sent), c.Prompt)
	}
}

func TestNotMyTasteTeachesAndUndoTakesItBack(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	s := &service{Store: db, Taste: tasted(db, nil), Context: ctx, scheduler: newScheduler(), Publish: func(int64, string, any) error { return nil }}
	var last int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 8 {
			last = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(1)})
			if _, err := tx.Exec(`UPDATE media SET tags='["clown"]' WHERE job_id IN (SELECT job_id FROM dream_jobs WHERE card_id=?)`, last); err != nil {
				return err
			}
			reason := "taste"
			// A glitch says nothing of taste.
			if i < 2 {
				reason = "glitch"
			}
			if _, err := s.decide(ctx, tx, a.ID, last, feedback{Action: "neither", Reason: reason}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	suggested := func() (out []string) {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			asks, err := taste.Asks(ctx, tx, a.ID)
			for _, ask := range asks {
				if ask.Suggested {
					out = append(out, ask.Phrase)
				}
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := suggested(); !slices.Equal(got, []string{"clown"}) {
		t.Fatalf("six Not My Taste passes should suggest their shared tag: %q", got)
	}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	r.SetPathValue("id", fmt.Sprint(last))
	w := httptest.NewRecorder()
	plugin.Handle(s.undo).Serve(w, r, a)
	if got := suggested(); w.Code != 204 || len(got) != 0 {
		t.Errorf("undo (%d) kept what the pass taught: %q", w.Code, got)
	}
}

// Undoing a card takes back the verdicts it gave, never one the person gave the result since.
func TestUndoKeepsALaterVerdict(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	s := &service{Store: db, Taste: tasted(db, nil), Context: ctx, scheduler: newScheduler(), Publish: func(int64, string, any) error { return nil }}
	var card int64
	var ids []int64
	if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		card = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(1)})
		if ids, err = resultIDs(ctx, tx, card, a.ID); err != nil {
			return err
		}
		_, err = s.decide(ctx, tx, a.ID, card, feedback{Action: "members", Members: map[int64]string{ids[0]: "like", ids[1]: "like"}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Verdict(ctx, a.ID, ids[0], new("hide")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.undo(ctx, a, named{ID: card}); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"hide", "neutral"} {
		if item, err := db.Media(ctx, a.ID, ids[i]); err != nil || item.Verdict != want {
			t.Errorf("result %d is %q after undo, want %q: %v", i, item.Verdict, want, err)
		}
	}
}

func TestComparisonSideNotMyTasteTeachesAndLocalTasteLikeStarsMedia(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	s := &service{Store: db, Taste: tasted(db, nil), Context: ctx, scheduler: newScheduler(), Publish: func(int64, string, any) error { return nil }}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for range 6 {
			card := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(1)})
			ids, err := resultIDs(ctx, tx, card, a.ID)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(`UPDATE media SET tags='["clown"]' WHERE id=?`, ids[1]); err != nil {
				return err
			}
			if _, err := s.decide(ctx, tx, a.ID, card, feedback{
				Action:  "members",
				Members: map[int64]string{ids[0]: "keep", ids[1]: "dislike"},
				Reasons: map[int64]string{ids[1]: "taste"},
			}); err != nil {
				return err
			}
		}
		var project int64
		if err := tx.QueryRow(`INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled,local_taste) VALUES (?,'Local','','','',1,1) RETURNING id`, a.ID).Scan(&project); err != nil {
			return err
		}
		card := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0)})
		if _, err := tx.Exec(`UPDATE dream_cards SET project_id=? WHERE id=?`, project, card); err != nil {
			return err
		}
		ids, err := resultIDs(ctx, tx, card, a.ID)
		if err != nil {
			return err
		}
		if _, err := s.decide(ctx, tx, a.ID, card, feedback{Action: "like"}); err != nil {
			return err
		}
		var verdict string
		var teaches bool
		if err := tx.QueryRow(`SELECT verdict FROM media WHERE id=?`, ids[0]).Scan(&verdict); err != nil {
			return err
		}
		if err := tx.QueryRow(`SELECT teaches FROM media_verdicts WHERE media_id=? ORDER BY id DESC LIMIT 1`, ids[0]).Scan(&teaches); err != nil {
			return err
		}
		if verdict != "star" || teaches {
			t.Fatalf("like in a local-taste project should star without teaching, got verdict=%q teaches=%v", verdict, teaches)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var suggested []string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		asks, err := taste.Asks(ctx, tx, a.ID)
		for _, ask := range asks {
			if ask.Suggested {
				suggested = append(suggested, ask.Phrase)
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(suggested, []string{"clown"}) {
		t.Fatalf("Not My Taste on comparison sides should teach Taste: %q", suggested)
	}
}

// A clip written ahead without a picture gives way to one that animates an image they like.
func TestAPlainClipGivesWayToAnAnimation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := service{Store: db, Taste: tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, VideoLimit: 10,
		DreamModels: []string{radiancefake.VideoModel}, scheduler: newScheduler()}
	var plain, picture int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{}')`, a.ID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,provider)
			VALUES (?,'single',1,'explore','video','pending','A sailor waves','x',0,'radiance') RETURNING id`, a.ID).Scan(&plain); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','m',0,'star') RETURNING id`, a.ID).Scan(&picture)
	}); err != nil {
		t.Fatal(err)
	}
	// Admission needs providers this service lacks, so only the choice of card is judged.
	_ = s.step(ctx, a.ID)
	var status string
	var animated int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT status FROM dream_cards WHERE id=?", plain).Scan(&status); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_cards WHERE source='animate' AND source_id=?", picture).Scan(&animated)
	}); err != nil {
		t.Fatal(err)
	}
	if status != "withdrawn" || animated != 1 {
		t.Fatalf("the plain clip is %s beside %d animations of the liked image", status, animated)
	}
}
