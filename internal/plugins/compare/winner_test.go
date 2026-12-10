package compare

import (
	"database/sql"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func TestClearingWinnerNeedsOwnLiveComparison(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, _ := fs.Sub(migrations, "migrations")
	if err := db.MigratePlugin(ctx, "compare", files); err != nil {
		t.Fatal(err)
	}
	owner, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
			VALUES (1,?1,'image','p',1,1,0,'image/png','','m','{}','',0);
			INSERT INTO comparisons(id,account_id,title,prompt,created_at,winner_id) VALUES (1,?1,'a','',0,1)`, owner.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}}
	clear := func(a store.Account) int {
		r := httptest.NewRequest(http.MethodPut, "/comparisons/1/winner", strings.NewReader(`{"mediaId":null}`))
		r.SetPathValue("id", "1")
		w := httptest.NewRecorder()
		s.winner(w, r, a)
		return w.Code
	}
	if code := clear(other); code != http.StatusNotFound {
		t.Fatalf("another account clearing the winner got %d, want 404", code)
	}
	var winner sql.NullInt64
	err = db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT winner_id FROM comparisons WHERE id=1").Scan(&winner)
	})
	if err != nil || !winner.Valid {
		t.Fatalf("winner = %v, %v; want kept", winner, err)
	}
	if code := clear(owner); code != http.StatusNoContent {
		t.Fatalf("the owner clearing the winner got %d, want 204", code)
	}
}
