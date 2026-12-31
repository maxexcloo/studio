package core

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Requests that each held a connection while waiting for a second would leave none for anybody.
func TestReadingDreamsStateTakesOneConnection(t *testing.T) {
	t.Parallel()
	db, a := dreamtest.DreamStore(t)
	testsqlite.OneReader(t, db)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	s := &Service{Store: db, Core: dreamtest.Tasted(db, nil), Enabled: func(string) bool { return false }}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		_, err := s.ReadState(ctx, tx, a)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
