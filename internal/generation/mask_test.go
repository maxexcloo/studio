package generation

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAPictureOfUnknownSizeTakesNoMask(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','a',0,0,0,'image/png','','fixture',7) RETURNING id`, a.ID).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	s := Service{Services: plugin.Services{Store: db}}
	if _, err := s.paintMask(ctx, a, Request{Mask: "subject", References: []int64{id}}); !errors.Is(err, failures.ErrReference) {
		t.Fatalf("a picture of unknown size: %v", err)
	}
}
