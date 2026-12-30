package database_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestReadReportsItsCancellation(t *testing.T) {
	t.Parallel()
	db := testsqlite.OpenStore(t)
	ctx, cancel := context.WithCancel(t.Context())
	err := db.Read(ctx, func(tx *sql.Tx) error {
		cancel()
		// The transaction rolls back in the background once its context ends.
		for tx.QueryRow("SELECT 1").Err() == nil {
			time.Sleep(time.Millisecond)
		}
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("a cancelled read should say so, not %v", err)
	}
}
