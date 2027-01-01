package dream

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/migrations"
	"github.com/maxexcloo/studio/internal/plugins/dream/quality"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// migratedBefore is a store with Dream's migrations before the named one, and the rest of them.
func migratedBefore(t *testing.T, before string) (*store.Store, accounts.Account, fs.FS) {
	t.Helper()
	ctx := t.Context()
	// 145 moves Taste's old cast into Dream's cards.
	taste := testsqlite.Layer{Key: "taste", Migrate: func(ctx context.Context, db *store.Store) error {
		return db.MigratePlugin(ctx, "taste", os.DirFS("../taste/migrations"))
	}}
	db, err := testsqlite.OpenLayered(ctx, filepath.Join(t.TempDir(), "studio.sqlite"), dreamtest.LibraryLayer, taste)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := db.MigratePlugin(ctx, "dream", testsqlite.MigrationsBefore(t, migrations.Files, before)); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, a, migrations.Files
}

// Make Images or Videos off reads as a daily limit of 0, and Never Pause as a pause of 0.
func TestMergedChoicesCarryOver(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a, sub := migratedBefore(t, "146")
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,settings) VALUES (?,'{"images":true,"videos":false,"neverPause":true,"pauseAfterUnseenImages":300,"mixComparisons":10}')`, a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_allocations VALUES (?,20,30)", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", sub); err != nil {
		t.Fatal(err)
	}
	s := newService(&core.Service{Store: db, Enabled: func(string) bool { return false }})
	s.Settings.ImageLimit, s.Settings.VideoLimit, s.Settings.UnseenLimit = 200, 100, 1000
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		if image, video := state.OwnLimits.Of(s.Settings, "image"), state.OwnLimits.Of(s.Settings, "video"); image != 20 || video != 0 {
			t.Errorf("daily limits are %d and %d, want 20 and 0", image, video)
		}
		if e := state.Effective; e.PauseAfterUnseenImages != 0 || e.PauseAfterUnseenVideos != 0 || e.MixComparisons != 10 {
			t.Errorf("settings did not carry over: %+v", e)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// An image set aside by the old brief review stays so, one still waiting is checked, and the dropped
// columns take no rows with them.
func TestOneReviewCarriesOver(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a, sub := migratedBefore(t, "152")
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO taste_ratings(id,account_id,created_at) VALUES (1,1,0);
			INSERT INTO dream_projects(id,account_id,name,description,styles,avoid,enabled) VALUES (1,1,'Pier','a pier','','',1)`); err != nil {
			return err
		}
		// 1 was set aside by the review, 2 waits for its next try, 3 is scored and 4 never reviewed.
		for i, query := range []string{
			"INSERT INTO dream_members(card_id,media_id,choice,rating_id,ai_attempts,ai_due) VALUES (1,1,'like',1,3,9)",
			"INSERT INTO dream_members(card_id,media_id,ai_attempts,ai_due) VALUES (2,2,1,9)",
			"INSERT INTO dream_members(card_id,media_id,ai_score,ai_note,ai_attempts,ai_reviewed_at) VALUES (3,3,8,'fine',1,9)",
			"SELECT 1",
		} {
			for _, q := range []string{
				`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (?1,1,'image','m','{}','done',0,0)`,
				`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id) VALUES (?1,1,'image','p'||?1,1,1,0,'image/png','a pier','m',0,?1)`,
				`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,project_id,kept) VALUES (?1,1,'single','image','ready','a pier','r',0,1,1)`,
				`INSERT INTO dream_jobs(card_id,job_id) VALUES (?1,?1)`,
				`INSERT INTO dream_quality(media_id,attempts,scored_at) VALUES (?1,2,5)`,
			} {
				if _, err := tx.ExecContext(ctx, q, i+1); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, query); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", sub); err != nil {
		t.Fatal(err)
	}
	var waiting, state string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT coalesce(group_concat(id),'') FROM (SELECT x.id"+quality.Unchecked+" AND c.account_id=?2 ORDER BY 1)", time.Now().UnixMilli(), a.ID).Scan(&waiting); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM dream_cards)||' '||(SELECT group_concat(media_id||choice||coalesce(ai_score,'')||ai_note) FROM dream_members)||' '||
			(SELECT group_concat(attempts) FROM dream_quality)`).Scan(&state)
	}); err != nil {
		t.Fatal(err)
	}
	if waiting != "2,4" || state != "4 1like,2,38fine 3,1,0,0" {
		t.Errorf("waiting for a check: %s; kept: %s", waiting, state)
	}
}

// Dropping the notes nothing reads keeps every card, its links and its images' marks.
func TestUnreadNotesGo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a, sub := migratedBefore(t, "157")
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (1,?1,'image','p',1,1,0,'image/png','a pier','m',0);
			INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,notes) VALUES (1,?1,'single','image','ready','a pier','r',0,'old');
			INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,parent_card) VALUES (2,?1,'single','image','ready','a reef','r',0,1);
			INSERT INTO dream_members(card_id,media_id,ai_score,ai_note) VALUES (1,1,8,'fine');
			INSERT INTO dream_quality(media_id,artefacts,note,placement_fault,scored_at) VALUES (1,7,'hazy','floating',5)`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", sub); err != nil {
		t.Fatal(err)
	}
	var state string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT (SELECT group_concat(id||prompt||coalesce(parent_card,'')) FROM dream_cards)||' '||
			(SELECT ai_score||ai_note FROM dream_members)||' '||(SELECT artefacts||placement_fault||scored_at FROM dream_quality)`).Scan(&state)
	}); err != nil || state != "1a pier,2a reef1 8fine 7floating5" {
		t.Errorf("kept %q: %v", state, err)
	}
}

// Automatic upscaling turns off for accounts saved with it, and one that chose a scale keeps it.
func TestAutomaticUpscalingTurnsOff(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a, sub := migratedBefore(t, "163")
	b, err := db.Accounts.SignIn(ctx, "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,settings) VALUES (?,'{"upscaleKept":"auto","mixNew":70}'),(?,'{"upscaleKept":"4x"}')`, a.ID, b.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", sub); err != nil {
		t.Fatal(err)
	}
	s := newService(&core.Service{Store: db, Enabled: func(string) bool { return false }})
	for _, want := range []struct {
		account accounts.Account
		upscale string
	}{{a, "off"}, {b, "4x"}} {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			state, err := s.ReadState(ctx, tx, want.account)
			if err == nil && (state.Settings.UpscaleKept != want.upscale || state.Defaults.UpscaleKept != "off") {
				t.Errorf("Upscale is %q, default %q; want %q, off", state.Settings.UpscaleKept, state.Defaults.UpscaleKept, want.upscale)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

// Comparisons keeps its share while the rest of the mix becomes new ideas, and cards written under the old
// rules are withdrawn unless they were begun or asked for.
func TestCardsThatRepeatAreWithdrawn(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a, sub := migratedBefore(t, "177")
	b, err := db.Accounts.SignIn(ctx, "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,settings) VALUES (?,'{"mixNew":10,"mixComparisons":15,"mixExisting":75,"targetLength":0}'),(?,'{"targetLength":20,"draftFirst":true}')`, a.ID, b.ID); err != nil {
			return err
		}
		for _, account := range []int64{a.ID, b.ID} {
			for _, card := range []string{"'love','image','pending',''", "'love','image','ready',''", "'love','video','generating',''", "'revisit','image','pending',''", "'revisit','image','pending','Trying what was added to the project'",
				"'series','image','pending',''", "'change','image','pending',''", "'comparison','video','pending',''", "'animate','video','pending','joined'", "'animate','video','pending','one picture'", "'comparison','image','pending',''", "'remaster','video','pending',''", "'extend','video','pending',''",
				"'taste','image','pending',''", "'steer','image','pending',''", "'saved','image','pending',''"} {
				if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,prompt,created_at,source,kind,status,reason) VALUES (?,'single','p',0,`+card+`)`, account); err != nil {
					return err
				}
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE dream_cards SET inputs=iif(reason='joined','{"referenceIds":[1,2],"referenceRoles":["start","end"]}','{"referenceIds":[1]}') WHERE source='animate'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", sub); err != nil {
		t.Fatal(err)
	}
	for account, want := range map[int64]string{
		a.ID: "love image,revisit image,revisit image,series image,change image,comparison video,animate video joined,remaster video,extend video",
		b.ID: "love image,revisit image,revisit image,series image,change image,comparison video,animate video joined",
	} {
		var got string
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT group_concat(source||' '||kind||iif(source='animate',' '||reason,'') ORDER BY id) FROM dream_cards WHERE account_id=? AND status='withdrawn'", account).Scan(&got)
		}); err != nil || got != want {
			t.Errorf("withdrew %q, want %q: %v", got, want, err)
		}
	}
	s := newService(&core.Service{Store: db, Enabled: func(string) bool { return false }})
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.ReadState(ctx, tx, a)
		var saved string
		if err == nil {
			err = tx.QueryRowContext(ctx, "SELECT settings FROM dream_accounts WHERE account_id=?", a.ID).Scan(&saved)
		}
		if state.Settings.MixComparisons != 15 || strings.Contains(saved, "mixNew") || strings.Contains(saved, "mixExisting") {
			t.Errorf("the mix became %d from %s", state.Settings.MixComparisons, saved)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
