package jobs_test

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestHotReadsUseTheirIndexes(t *testing.T) {
	t.Parallel()
	s, account := testsqlite.OpenOwned(t)
	// Of many failed jobs, few are to be tried again.
	if err := s.Write(t.Context(), func(tx *sql.Tx) error {
		for i := range 500 {
			retry := 0
			if i%100 == 0 {
				retry = i + 1
			}
			if _, err := tx.Exec(`INSERT INTO jobs(account_id,kind,status,model,request,created_at,updated_at,retry_at)
				VALUES (?,'image','failed','m','{}',1,1,?)`, account, retry); err != nil {
				return err
			}
		}
		_, err := tx.Exec("ANALYZE")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		query string
		args  []any
		index string
	}{
		{"SELECT id FROM jobs " + jobs.FromOrigin(provenance.Origin{Kind: "chat", Ref: "a"}) + " ORDER BY id DESC", []any{1, "chat", "a"}, "jobs_origin_ref"},
		{"SELECT id FROM jobs " + jobs.Retrying, nil, "jobs_retrying"},
		{"SELECT max(created_at) FROM model_samples WHERE kind = ? AND succeeded", []any{"image"}, "model_samples_kind"},
		{"SELECT media_id, vector FROM media_vectors WHERE account_id = ? ORDER BY media_id", []any{1}, "media_vectors_account_media"},
	} {
		if plan := testsqlite.Plan(t, s, c.query, c.args...); !strings.Contains(plan, c.index) || strings.Contains(plan, "TEMP B-TREE") {
			t.Errorf("%s plans %q, want %s", c.query, plan, c.index)
		}
	}
	if err := s.Optimise(t.Context()); err != nil {
		t.Fatal(err)
	}
	var pages int
	if err := s.ReadDB.QueryRow("PRAGMA cache_size").Scan(&pages); err != nil || pages != -16000 {
		t.Errorf("cache_size is %d: %v", pages, err)
	}
}
