package listing_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func perfStore(t *testing.T) (*store.Store, accounts.Account) {
	t.Helper()
	s, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	account, err := s.Accounts.Account(t.Context(), "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	return s, account
}

func TestOriginRefPrefixReadsARange(t *testing.T) {
	t.Parallel()
	s, account := testsqlite.OpenOwned(t)
	where, args := listing.FilterWhere(account, listing.GalleryFilter{OriginRefPrefix: "trail:"})
	query := "SELECT count(*) FROM media INDEXED BY media_origin_ref WHERE " + strings.Join(where, " AND ")
	if plan := testsqlite.Plan(t, s, query, args...); !strings.Contains(plan, "origin_ref>? AND origin_ref<?") {
		t.Errorf("a reference's prefix plans %q, want a range of media_origin_ref", plan)
	}
}

func TestOriginRefPrefixKeepsWholeThreads(t *testing.T) {
	t.Parallel()
	s, account := perfStore(t)
	want := map[string]bool{"trail:": true, "trail:a": true, "trail:\u00e9": true, "trail": false, "trail;": false, "trai": false, "": false, "Trail:a": false}
	for ref := range want {
		if _, err := s.WriteDB.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,origin_ref)
			VALUES (?,'image',?,1,1,0,'image/png','','',1,'composer',?)`, account.ID, "m/"+ref, ref); err != nil {
			t.Fatal(err)
		}
	}
	items, err := s.Listing.Gallery(t.Context(), account.ID, listing.GalleryFilter{OriginRefPrefix: "trail:"}, nil, 20)
	if err != nil || len(items) != 3 {
		t.Fatalf("listed %d items: %v", len(items), err)
	}
	for _, m := range items {
		if !want[m.OriginRef] {
			t.Errorf("listed %q", m.OriginRef)
		}
	}
}

// A page reads its items' sets, copies and characters together, as one item's own read gives them.
func TestAPageReadsItemsWhole(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, account := perfStore(t)
	other, err := s.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Write(ctx, func(tx *sql.Tx) error {
		for _, query := range []string{
			"INSERT INTO sets(id,account_id,origin,title,notes,created_at) VALUES (7,?1,'composer','Coast','For Sam',1)",
			"INSERT INTO jobs(id,account_id,kind,status,model,request,created_at,started_at,updated_at) VALUES (5,?1,'image','done','m','{}',1,2,9),(6,?1,'image','failed','m','{}',1,2,9)",
			`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,set_id,job_id,upscale_id,hidden) VALUES
				(1,?1,'image','a',8,8,0,'image/png','','m',1,NULL,NULL,NULL,1),(2,?1,'image','b',4,4,0,'image/png','','m',2,7,5,1,0),
				(3,?1,'image','c',4,4,0,'image/png','','m',3,NULL,6,NULL,0)`,
			"INSERT INTO characters(id,account_id,name,appearance,face) VALUES (1,?1,'Ada','',2),(2,?1,'Bea','',NULL)",
			"INSERT INTO media_characters VALUES (2,2),(2,1)",
		} {
			if _, err := tx.Exec(query, account.ID); err != nil {
				return fmt.Errorf("%s: %w", query, err)
			}
		}
		// Someone else's character doesn't name this account's item.
		_, err := tx.Exec("INSERT INTO characters(id,account_id,name,appearance,face) VALUES (3,?,'Cyd','',3)", other.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	page, err := s.Listing.Gallery(ctx, account.ID, listing.GalleryFilter{}, nil, 10)
	if err != nil || len(page) != 2 {
		t.Fatalf("page %+v: %v", page, err)
	}
	for _, m := range page {
		one, err := s.Items.Media(ctx, account.ID, m.ID)
		if err != nil {
			t.Fatal(err)
		}
		title := m.Title
		written, err := s.Items.EditMedia(ctx, account.ID, m.ID, &title, nil)
		if err != nil {
			t.Fatal(err)
		}
		for how, other := range map[string]items.Media{"alone": one, "after a write": written} {
			if got, want := mustJSON(t, m), mustJSON(t, other); got != want {
				t.Errorf("on a page:\n%s\n%s:\n%s", got, how, want)
			}
		}
	}
	m := page[1]
	if m.SetTitle != "Coast" || m.SetNotes != "For Sam" || m.UpscaleWidth != 8 || m.RunTime != 7 || !slices.Equal(m.Characters, []int64{1, 2}) {
		t.Errorf("item read as %+v", m)
	}
	if page[0].RunTime != 0 || len(page[0].Characters) != 0 {
		t.Errorf("item read as %+v", page[0])
	}
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
