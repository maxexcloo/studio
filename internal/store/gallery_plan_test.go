package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A gallery that is mostly listed items, as a person's own is, is where the planner once chose
// to read the whole table.
func TestCountsAndTimelineReadTheListingIndex(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "studio.sqlite")
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	account, err := s.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	err = s.Write(ctx, func(tx *sql.Tx) error {
		for i := range 3000 {
			if _, err := tx.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin)
				VALUES (?,'image',?,1024,1024,0,'image/png','a gum tree','model',?,'composer')`, account.ID, fmt.Sprint("m/", i), i+1); err != nil {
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
	if s, err = Open(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for name, filter := range map[string]GalleryFilter{"all": {Kind: "image"}, "an origin": {Kind: "image", Origins: []string{"dream"}}, "pending": {Kind: "image", Review: "pending"}} {
		where, args := galleryWhere(account.ID, filter)
		var id, parent, unused int
		var plan string
		if err := s.read.QueryRow("EXPLAIN QUERY PLAN SELECT count(*) FROM media WHERE "+strings.Join(where, " AND "), args...).Scan(&id, &parent, &unused, &plan); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(plan, "media_listed") {
			t.Errorf("counting %s plans %q, want the listing index", name, plan)
		}
	}
	if periods, err := s.Timeline(ctx, account.ID, GalleryFilter{Kind: "image"}, time.UTC, "day"); err != nil || len(periods) != 1 || periods[0].Items != 3000 {
		t.Fatalf("timeline %v: %v", periods, err)
	}
}
