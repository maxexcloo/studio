package worker

import (
	"database/sql"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// A card written before they marked something never is withdrawn instead of made; one Studio only learnt they
// avoid is kept.
func TestDreamWithdrawsAWaitingCardTheyNowRuleOut(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		say       func(*testing.T, *store.Store, int64)
		withdrawn bool
	}{"marked never": {dreamtest.NeverHats, true}, "learnt": {dreamtest.AvoidHats, false}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			waitingCard(t, c.say, c.withdrawn)
		})
	}
}

func waitingCard(t *testing.T, say func(*testing.T, *store.Store, int64), ruledOut bool) {
	t.Helper()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 10,
		ReadModels: dreaming(radiancefake.ImageModel), Scheduler: core.NewScheduler()})
	cards := map[string]int64{"A sailor in a wide hat": 0, "A sailor on that chat show": 0}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{"mixComparisons":100}')`, a.ID); err != nil {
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
	say(t, db, a.ID)
	// Admission needs providers this service lacks, so only the screening is judged.
	for range 2 {
		_ = s.step(ctx, a.ID)
	}
	for prompt, withdrawn := range map[string]bool{"A sailor in a wide hat": ruledOut, "A sailor on that chat show": false} {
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

// A clip written ahead without a picture gives way to one that animates an image they like.
func TestAPlainClipGivesWayToAnAnimation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, VideoLimit: 10,
		ReadModels: dreaming(radiancefake.VideoModel), Scheduler: core.NewScheduler()})
	var plain, picture int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{}')`, a.ID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,provider)
			VALUES (?,'single',1,'taste','video','pending','A sailor waves','x',0,'radiance') RETURNING id`, a.ID).Scan(&plain); err != nil {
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
