package gallery

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

func TestSearchFiltersByFamilies(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			_, _ = io.WriteString(w, `{"object":"list","data":[
				{"id":"sdxl-a","state":"cold","metadata":{"brand":"SDXL","family_name":"sdxl"},"capabilities":{"image_generation":true}},
				{"id":"flux-dev","state":"cold","metadata":{"brand":"Flux 2","family_name":"flux2"},"capabilities":{"image_generation":true}}
			]}`)
			return
		}
		http.NotFound(w, r)
	}))
	defer upstream.Close()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	account, err := db.Accounts.Account(t.Context(), "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		for _, m := range []items.Media{
			{Path: "a.png", Prompt: "one", Model: "sdxl-a", CreatedAt: 1000},
			{Path: "b.png", Prompt: "two", Model: "flux-dev", CreatedAt: 2000},
			{Path: "c.png", Prompt: "three", Model: "grok-imagine-image-2.0", CreatedAt: 3000},
		} {
			if _, err := tx.ExecContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image',?,64,64,0,'image/png',?,?,?)`, account.ID, m.Path, m.Prompt, m.Model, m.CreatedAt); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	s := services{plugin.Services{
		Store:    db,
		Radiance: radiance.New(upstream.URL, "fixture-key"),
		Enabled:  func(string) bool { return false },
		Publish:  func(int64, string, any) error { return nil },
	}}
	totalOf := func(raw string) int {
		t.Helper()
		res, err := s.search(t.Context(), account, json.RawMessage(raw))
		if err != nil {
			t.Fatalf("search %s: %v", raw, err)
		}
		return res.(map[string]any)["total"].(int)
	}
	if got := totalOf(`{"families":["sdxl"]}`); got != 1 {
		t.Fatalf("families=[sdxl]: got %d, want 1", got)
	}
	if got := totalOf(`{"families":["sdxl","grok-imagine"]}`); got != 2 {
		t.Fatalf("families=[sdxl,grok-imagine]: got %d, want 2", got)
	}
	if got := totalOf(`{"families":["unknown"]}`); got != 0 {
		t.Fatalf("families=[unknown]: got %d, want 0", got)
	}
	saved, err := s.gallery(t.Context(), account, json.RawMessage(`{"action":"save_view","view":"SDXL","filters":{"families":["sdxl"]}}`))
	if err != nil || saved.(map[string]any)["count"].(int) != 1 {
		t.Fatalf("save_view with families: %+v %v", saved, err)
	}
	if got := totalOf(`{"view":"SDXL"}`); got != 1 {
		t.Fatalf("search by family view: got %d, want 1", got)
	}

	// A view keeps its collection, and says so once that is deleted.
	coast, err := db.Listing.SaveCollection(t.Context(), account.ID, listing.Collection{ID: "coast", Name: "Coast"}, &[]int64{1})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.gallery(t.Context(), account, json.RawMessage(`{"action":"save_view","view":"Shore","filters":{"collection":"coast"}}`)); err != nil {
		t.Fatal(err)
	}
	if got := totalOf(`{"view":"Shore"}`); got != 1 {
		t.Fatalf("search by a collection's view: got %d, want 1", got)
	}
	if err := db.Listing.DeleteCollection(t.Context(), account.ID, coast.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.search(t.Context(), account, json.RawMessage(`{"view":"Shore"}`)); err == nil || !strings.Contains(err.Error(), "deleted") {
		t.Fatalf("a view of a deleted collection: %v", err)
	}
	// The gallery couldn't open these as saved.
	for _, filters := range []string{`{"set":1}`, `{"from":"2026-01-01"}`, `{"review":"pending"}`, `{"imported":true,"review":"archived"}`} {
		if _, err := s.gallery(t.Context(), account, json.RawMessage(`{"action":"save_view","view":"Odd","filters":`+filters+`}`)); err == nil {
			t.Errorf("save_view kept %s", filters)
		}
	}
}

// A tool's dates are whole days where the person is, the last one included, across a clock change.
func TestSearchMarksCloseMatches(t *testing.T) {
	t.Parallel()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	account, err := db.Accounts.Account(t.Context(), "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		for i, prompt := range []string{"A rainy street at night", "A street at night", "Night sky"} {
			if _, err := tx.ExecContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image',?,64,64,0,'image/png',?,'fixture',?)`, account.ID, prompt, prompt, i+1); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	s := services{plugin.Services{Store: db, Enabled: func(string) bool { return false }}}
	// Each page of one goes on from the last.
	var got []string
	cursor := ""
	for range 2 {
		found, err := s.search(t.Context(), account, json.RawMessage(`{"query":"rainy street at night","limit":1,"cursor":"`+cursor+`"}`))
		if err != nil {
			t.Fatal(err)
		}
		page := found.(map[string]any)
		if page["total"] != 2 {
			t.Fatalf("total: %v", page["total"])
		}
		for _, item := range page["items"].([]any) {
			media := item.(map[string]any)["media"].(map[string]any)
			got = append(got, fmt.Sprint(media["prompt"], " ", media["close"]))
		}
		cursor, _ = page["nextCursor"].(string)
	}
	if want := []string{"A rainy street at night <nil>", "A street at night true"}; !slices.Equal(got, want) || cursor != "" {
		t.Fatalf("got %q, next %q", got, cursor)
	}
}

func TestDatesAreThePersonsDays(t *testing.T) {
	t.Parallel()
	upkeep := services{plugin.Services{Switches: config.Background{Timezone: "Australia/Sydney"}, Enabled: func(string) bool { return true }}}
	browser := services{plugin.Services{Switches: config.Background{Timezone: "UTC"}, Enabled: func(string) bool { return true }}}
	filter := func(s services, ctx context.Context, args searchArgs) (listing.GalleryFilter, error) {
		search, err := s.named(ctx, accounts.Account{}, args)
		if err != nil {
			return listing.GalleryFilter{}, err
		}
		return s.actions().Filter(search, nil, nil)
	}
	for _, test := range []struct {
		from, until string
		start, end  time.Time
	}{
		// Clocks went forward on 4 October 2026 and back on 5 April.
		{"2026-10-03", "2026-10-03", time.Date(2026, 10, 2, 14, 0, 0, 0, time.UTC), time.Date(2026, 10, 3, 14, 0, 0, 0, time.UTC)},
		{"2026-10-04", "2026-10-04", time.Date(2026, 10, 3, 14, 0, 0, 0, time.UTC), time.Date(2026, 10, 4, 13, 0, 0, 0, time.UTC)},
		{"2026-04-05", "2026-04-06", time.Date(2026, 4, 4, 13, 0, 0, 0, time.UTC), time.Date(2026, 4, 6, 14, 0, 0, 0, time.UTC)},
	} {
		args := searchArgs{From: test.from, Until: test.until}
		mcp, err := filter(upkeep, t.Context(), args)
		if err != nil {
			t.Fatal(err)
		}
		chat, err := filter(browser, plugin.WithZone(t.Context(), "Australia/Sydney"), args)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range []listing.GalleryFilter{mcp, chat} {
			if f.From == nil || f.Until == nil || *f.From != test.start.UnixMilli() || *f.Until != test.end.UnixMilli() {
				t.Errorf("%s to %s: got %v to %v", test.from, test.until, f.From, f.Until)
			}
		}
	}
}
