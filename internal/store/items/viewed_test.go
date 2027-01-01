package items_test

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/testsqlite"
)

// TestItemsFromBeforeViewTrackingCountAsViewed checks that migration 074 marks what was made before
// views were recorded as viewed, and leaves newer items, viewed ones and Dream's deck alone.
func TestItemsFromBeforeViewTrackingCountAsViewed(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "studio.db")
	db, err := testsqlite.OpenAt(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	const began = 1_000_000
	account, err := db.Accounts.Account(ctx, "viewer", "Viewer")
	if err != nil || account.ID != 1 {
		t.Fatal(account.ID, err)
	}
	for _, query := range []string{
		"UPDATE schema_migrations SET applied_at = 1000000 WHERE scope = '' AND name = '009_parity.sql'",
		"DELETE FROM schema_migrations WHERE scope = '' AND name >= '074_viewed_before_tracking.sql'",
		"DROP TABLE queue_model_holds",
		"DROP TABLE recipes",
		"DROP INDEX media_captions",
		"DROP INDEX jobs_own_updated",
		"CREATE INDEX media_trash ON media(deleted_at) WHERE deleted_at IS NOT NULL",
		"DROP VIEW shown_characters",
		"DROP TABLE media_characters",
		"ALTER TABLE jobs DROP COLUMN characters",
		"ALTER TABLE jobs DROP COLUMN set_aside",
		"DROP TABLE characters",
		"ALTER TABLE model_samples DROP COLUMN cached_tokens",
		"ALTER TABLE model_samples DROP COLUMN first_answer_ms",
		"ALTER TABLE model_samples DROP COLUMN reason",
		"ALTER TABLE model_samples DROP COLUMN retries",
		"ALTER TABLE library_names DROP COLUMN base",
		"ALTER TABLE model_capabilities DROP COLUMN min_pixels",
		"DROP TABLE deleted_accounts",
		"DROP TABLE media_search_vocab",
		"ALTER TABLE sets DROP COLUMN pinned",
		"ALTER TABLE sets DROP COLUMN notes",
		"DROP INDEX jobs_account_started",
		"DROP INDEX jobs_retry_of",
		"ALTER TABLE jobs DROP COLUMN prompt_history",
		"ALTER TABLE jobs DROP COLUMN retry_of",
		"ALTER TABLE jobs DROP COLUMN error_detail",
		"ALTER TABLE jobs DROP COLUMN error_code",
		"ALTER TABLE jobs DROP COLUMN upscale_model",
		"ALTER TABLE jobs DROP COLUMN upscale_size",
		"ALTER TABLE jobs DROP COLUMN upscale_strength",
		"ALTER TABLE jobs DROP COLUMN result_title",
		"ALTER TABLE jobs DROP COLUMN lane",
		"ALTER TABLE jobs DROP COLUMN speed",
		"ALTER TABLE jobs DROP COLUMN draft",
		"ALTER TABLE jobs DROP COLUMN enhance_add_ons",
		"ALTER TABLE media DROP COLUMN frame_rate",
		"ALTER TABLE media DROP COLUMN plays",
		"ALTER TABLE media DROP COLUMN prompt_history",
		"ALTER TABLE media DROP COLUMN draft",
		"ALTER TABLE media_verdicts DROP COLUMN teaches",
		"DROP INDEX push_subscriptions_session",
		"ALTER TABLE push_subscriptions DROP COLUMN session",
		"ALTER TABLE sessions DROP COLUMN user_agent",
		"DROP TABLE benchmark_runs",
		"DROP TABLE voices",
		"ALTER TABLE sessions RENAME COLUMN used_at TO expires_at",
		`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,hidden,viewed_at) VALUES
			(1,1,'image','old.png',1,1,0,'image/png','a lighthouse','fixture-model',500,0,NULL),
			(2,1,'image','seen.png',1,1,0,'image/png','a lighthouse','fixture-model',500,0,700),
			(3,1,'image','deck.png',1,1,0,'image/png','a lighthouse','fixture-model',500,1,NULL),
			(4,1,'image','new.png',1,1,0,'image/png','a lighthouse','fixture-model',2000000,0,NULL)`,
	} {
		if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, query); return err }); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	if db, err = testsqlite.OpenAt(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for id, want := range map[int64]int64{1: began, 2: 700, 3: 0, 4: 0} {
		m, err := db.Items.Media(ctx, 1, id)
		if got := m.ViewedAt; err != nil || (got == nil) != (want == 0) || got != nil && *got != want {
			t.Fatalf("item %d: viewed %v, want %v (%v)", id, m.ViewedAt, want, err)
		}
	}
}
