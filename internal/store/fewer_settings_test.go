package store_test

import (
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// The settings that went leave an account's others alone. The upgrades Bulk Draft made in the background stay out
// of the queue: one waiting is stopped, one running goes on, and every other job is as it was.
func TestRemovedSettingsAreForgotten(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "176", `INSERT INTO accounts(id,subject,name) VALUES (1,'a','A'),(2,'b','B')`,
		`INSERT INTO account_preferences VALUES
			(1,'{"draftBulkMin":10,"draftBulkImages":"remake","compactDays":false,"tileDifferences":"never","tileCaptions":"always","imageCount":2}'),
			(2,'{"reviewFirst":false}')`,
		`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at,origin,origin_ref,draft) VALUES
			(1,1,'image','m','{}','done',5,7,'dream','draft',0),(2,1,'upscale','m','{}','failed',5,7,'dream','draft',0),
			(3,1,'upscale','m','{}','queued',5,7,'dream','draft',0),(4,1,'upscale','m','{}','running',5,7,'dream','draft',0),
			(5,1,'image','m','{}','queued',5,7,'dream','12',0),(6,1,'image','m','{}','failed',5,7,'composer','',1)`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		for account, want := range map[int64]string{1: `{"tileCaptions":"always","imageCount":2}`, 2: `{"reviewFirst":false}`} {
			var got string
			if err := tx.QueryRowContext(ctx, "SELECT value FROM account_preferences WHERE account_id=?", account).Scan(&got); err != nil {
				return err
			}
			if got != want {
				t.Errorf("account %d keeps %s, want %s", account, got, want)
			}
		}
		for id, want := range map[int64]string{1: "composer//done/true", 2: "composer//failed/true", 3: "composer//cancelled/true", 4: "composer//running/false",
			5: "dream/12/queued/false", 6: "composer//failed/false"} {
			var got string
			if err := tx.QueryRowContext(ctx, `SELECT origin||'/'||origin_ref||'/'||status||'/'||iif(archived_at IS NULL,'false','true') FROM jobs WHERE id=?`, id).Scan(&got); err != nil {
				return err
			}
			if got != want {
				t.Errorf("job %d became %s, want %s", id, got, want)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if prefs, err := db.Settings.Preferences(ctx, 1); err != nil || prefs.ImageCount == nil || *prefs.ImageCount != 2 {
		t.Errorf("preferences read as %+v: %v", prefs, err)
	}
}
