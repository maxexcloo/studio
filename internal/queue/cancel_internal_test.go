package queue

import (
	"database/sql"
	"testing"
)

// A job whose run has recorded its failure but not yet returned is cleared like any failed job.
func TestStoppingAJustFailedJobClearsIt(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	job := f.admit("warm", "composer")
	f.next()
	active := f.q.activeRun(job.ID)
	active.mu.Lock()
	failed := active.job
	failed.Status, failed.Error = "failed", "fixture failed"
	err := f.q.update(active, failed, silent)
	active.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.q.Cancel(t.Context(), f.account.ID, job.ID); err != nil {
		t.Fatal(err)
	}
	var archived sql.NullInt64
	if err := f.q.db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT archived_at FROM jobs WHERE id=?", job.ID).Scan(&archived)
	}); err != nil {
		t.Fatal(err)
	}
	if !archived.Valid {
		t.Fatal("the failed job stayed in the queue")
	}
}
