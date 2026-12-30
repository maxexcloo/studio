package store

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func perfStore(t *testing.T) (*Store, accounts.Account) {
	t.Helper()
	s, err := openTest(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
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

func planOf(t *testing.T, s *Store, query string, args ...any) string {
	t.Helper()
	rows, err := s.ReadDB.Query("EXPLAIN QUERY PLAN "+query, args...)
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
	return strings.Join(steps, "; ")
}

func TestHotReadsUseTheirIndexes(t *testing.T) {
	t.Parallel()
	s, account := perfStore(t)
	// Of many failed jobs, few are to be tried again.
	if err := s.Write(t.Context(), func(tx *sql.Tx) error {
		for i := range 500 {
			retry := 0
			if i%100 == 0 {
				retry = i + 1
			}
			if _, err := tx.Exec(`INSERT INTO jobs(account_id,kind,status,model,request,created_at,updated_at,retry_at)
				VALUES (?,'image','failed','m','{}',1,1,?)`, account.ID, retry); err != nil {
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
		{"SELECT id FROM jobs " + fromOrigin(provenance.Origin{Kind: "chat", Ref: "a"}) + " ORDER BY id DESC", []any{1, "chat", "a"}, "jobs_origin_ref"},
		{"SELECT id FROM jobs " + retrying, nil, "jobs_retrying"},
		{"SELECT max(created_at) FROM model_samples WHERE kind = ? AND succeeded", []any{"image"}, "model_samples_kind"},
		{"SELECT media_id, vector FROM media_vectors WHERE account_id = ? ORDER BY media_id", []any{1}, "media_vectors_account_media"},
	} {
		if plan := planOf(t, s, c.query, c.args...); !strings.Contains(plan, c.index) || strings.Contains(plan, "TEMP B-TREE") {
			t.Errorf("%s plans %q, want %s", c.query, plan, c.index)
		}
	}
	where, args := filterWhere(account.ID, GalleryFilter{OriginRefPrefix: "trail:"})
	query := "SELECT count(*) FROM media INDEXED BY media_origin_ref WHERE " + strings.Join(where, " AND ")
	if plan := planOf(t, s, query, args...); !strings.Contains(plan, "origin_ref>? AND origin_ref<?") {
		t.Errorf("a reference's prefix plans %q, want a range of media_origin_ref", plan)
	}
	if err := s.Optimise(t.Context()); err != nil {
		t.Fatal(err)
	}
	var pages int
	if err := s.ReadDB.QueryRow("PRAGMA cache_size").Scan(&pages); err != nil || pages != -16000 {
		t.Errorf("cache_size is %d: %v", pages, err)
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
	items, err := s.Gallery(t.Context(), account.ID, GalleryFilter{OriginRefPrefix: "trail:"}, nil, 20)
	if err != nil || len(items) != 3 {
		t.Fatalf("listed %d items: %v", len(items), err)
	}
	for _, m := range items {
		if !want[m.OriginRef] {
			t.Errorf("listed %q", m.OriginRef)
		}
	}
}

func TestRatedEnoughNeedsBoth(t *testing.T) {
	t.Parallel()
	s, account := perfStore(t)
	n := 0
	add := func(verdict string, hidden bool) {
		t.Helper()
		n++
		if _, err := s.WriteDB.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,embedded,hidden)
			VALUES (?,'image',?,1,1,0,'image/png','','',1,?,1,?)`, account.ID, fmt.Sprint(n), verdict, hidden); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want bool) {
		t.Helper()
		if got, err := s.RatedEnough(t.Context(), account.ID, 2); err != nil || got != want {
			t.Fatalf("after %d items got %v %v, want %v", n, got, err, want)
		}
	}
	check(false)
	add("star", false)
	add("star", false)
	add("star", false)
	add("neutral", false)
	add("hide", false)
	add("hide", true)
	check(false)
	add("hide", false)
	check(true)
}

// A search holds only what it finds, whatever the IDs.
func TestFoundIsSparse(t *testing.T) {
	t.Parallel()
	s, account := perfStore(t)
	const far = int64(1) << 40
	for id, prompt := range map[int64]string{3: "red dress", far: "a red dress", far + 5: "a dress, red", far + 9: "blue coat"} {
		if _, err := s.WriteDB.Exec(`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,?,'image',?,1,1,0,'image/png',?,'',1)`, id, account.ID, fmt.Sprint(id), prompt); err != nil {
			t.Fatal(err)
		}
	}
	filter := GalleryFilter{Search: "red dress"}
	if err := s.find(t.Context(), account.ID, &filter); err != nil {
		t.Fatal(err)
	}
	f := filter.found
	if !slices.Equal(f.ids, []int64{3, far, far + 5}) || !slices.Equal(f.tiers, []uint8{tierPhrase, tierPhrase, tierWhole}) {
		t.Fatalf("found %v in tiers %v", f.ids, f.tiers)
	}
	if f.tier(far+9) != 0 || f.tier(-1) != 0 || (*found)(nil).tier(3) != 0 {
		t.Error("an item not found has a tier")
	}
	if got := f.within(tierWhole, math.MaxUint8); got != fmt.Sprintf("[%d]", far+5) {
		t.Errorf("found whole: %s", got)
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
	page, err := s.Gallery(ctx, account.ID, GalleryFilter{}, nil, 10)
	if err != nil || len(page) != 2 {
		t.Fatalf("page %+v: %v", page, err)
	}
	for _, m := range page {
		one, err := s.Media(ctx, account.ID, m.ID)
		if err != nil {
			t.Fatal(err)
		}
		title := m.Title
		written, err := s.EditMedia(ctx, account.ID, m.ID, &title, nil)
		if err != nil {
			t.Fatal(err)
		}
		for how, other := range map[string]Media{"alone": one, "after a write": written} {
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
