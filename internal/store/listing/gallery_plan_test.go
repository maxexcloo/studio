package listing_test

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A gallery that is mostly listed items, as a person's own is, is where the planner once chose
// to read the whole table.
func TestCountsAndTimelineReadTheListingIndex(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "studio.sqlite")
	s, err := testsqlite.OpenAt(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	account, err := s.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	err = s.Write(ctx, func(tx *sql.Tx) error {
		insert, err := tx.PrepareContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin)
			VALUES (?,'image',?,1024,1024,0,'image/png','a gum tree','model',?,'composer')`)
		if err != nil {
			return err
		}
		defer insert.Close()
		for i := range 3000 {
			if _, err := insert.ExecContext(ctx, account.ID, fmt.Sprint("m/", i), i+1); err != nil {
				return err
			}
		}
		return nil
	})
	s.Close()
	if err != nil {
		t.Fatal(err)
	}
	// Opening gathers the planner's statistics.
	if s, err = testsqlite.OpenAt(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	unviewed := false
	for name, c := range map[string]struct {
		filter listing.GalleryFilter
		// scan is the covering index that scans the filtered items without touching the table.
		scan string
		// newest is the index that finds a run's or a chat's newer item without reading its row.
		newest string
	}{
		"all":       {filter: listing.GalleryFilter{Kind: "image"}, scan: "COVERING INDEX media_listed"},
		"disliked":  {filter: listing.GalleryFilter{Kind: "image", Verdict: "hide"}, scan: "COVERING INDEX media_listed"},
		"an origin": {filter: listing.GalleryFilter{Kind: "image", Origins: []string{"dream"}}, scan: "COVERING INDEX media_listed"},
		"imported":  {filter: listing.GalleryFilter{Kind: "image", Imported: true}, scan: "COVERING INDEX media_listed"},
		"uploads":   {filter: listing.GalleryFilter{Kind: "image", Uploads: true}, scan: "COVERING INDEX media_listed"},
		"pending":   {filter: listing.GalleryFilter{Kind: "image", Review: "pending"}, scan: "COVERING INDEX media_listed"},
		"review":    {filter: listing.GalleryFilter{Kind: "image", Review: "pending", Verdict: "neutral", Viewed: &unviewed}, scan: "COVERING INDEX media_listed"},
		"runs":      {listing.GalleryFilter{Kind: "image", Folded: true}, "COVERING INDEX media_listed", "COVERING INDEX media_set"},
		"chats":     {listing.GalleryFilter{Kind: "image", Chats: true}, "COVERING INDEX media_origin_ref", "COVERING INDEX media_origin_ref (account_id=? AND origin_ref=? AND created_at>?)"},
	} {
		where, args := listing.FilterWhere(account.ID, c.filter)
		rows, err := s.ReadDB.Query("EXPLAIN QUERY PLAN SELECT count(*) FROM media WHERE "+strings.Join(where, " AND "), args...)
		if err != nil {
			t.Fatal(err)
		}
		steps, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
			var id, parent, unused int
			var step string
			err := rows.Scan(&id, &parent, &unused, &step)
			return step, err
		})
		if err != nil {
			t.Fatal(err)
		}
		if plan := strings.Join(steps, "; "); !strings.Contains(steps[0], c.scan) || !strings.Contains(plan, c.newest) {
			t.Errorf("counting %s plans %q, want %q and %q", name, plan, c.scan, c.newest)
		}
	}
	if periods, err := s.Listing.Timeline(ctx, account.ID, listing.GalleryFilter{Kind: "image"}, time.UTC, "day"); err != nil || len(periods) != 1 || periods[0].Items != 3000 {
		t.Fatalf("timeline %v: %v", periods, err)
	}
}
