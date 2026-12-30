package listing_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestWordsMeetByTheirForms(t *testing.T) {
	t.Parallel()
	for _, same := range [][]string{
		{"rain", "rains", "rainy", "raining", "rained"}, {"run", "running"}, {"dance", "dancing", "dances", "danced"},
		{"city", "cities"}, {"dress", "dresses"}, {"sun", "sunny"}, {"smoke", "smoky", "smoking"}, {"fog", "foggy"},
		{"woman", "women"}, {"leaf", "leaves", "leafy"}, {"box", "boxes"}, {"carry", "carried", "carrying"},
	} {
		for _, a := range same {
			for _, b := range same {
				if !slices.Contains(listing.Forms(a), b) {
					t.Errorf("%s doesn't find %s: %v", a, b, listing.Forms(a))
				}
			}
		}
	}
	for _, apart := range [][2]string{{"party", "part"}, {"wine", "win"}, {"even", "evening"}, {"mile", "mill"}, {"ear", "earring"},
		{"fairy", "fair"}, {"café", "caf"}, {"red", "reed"}} {
		if slices.Contains(listing.Forms(apart[0]), apart[1]) || slices.Contains(listing.Forms(apart[1]), apart[0]) {
			t.Errorf("%s and %s meet", apart[0], apart[1])
		}
	}
}

// A search of several words lists the words as typed first, then every word in any order and form,
// then most of them, each in the sort's order; filters, counts, days and pages see the same items.
func TestSearchListsBestMatchesFirst(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	account, err := s.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	add := func(owner int64, prompt, title, caption string, tags ...string) (id int64) {
		t.Helper()
		if tags == nil {
			tags = []string{}
		}
		raw, _ := json.Marshal(tags)
		if err := s.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,title,caption,tags,model,created_at,origin,set_id)
				VALUES (?,'image','m',64,64,0,'image/png',?,?,?,?,'flux-dev',(SELECT 1000+count(*) FROM media),'composer',
				(SELECT max(id) FROM sets WHERE account_id=?)) RETURNING id`, owner, prompt, title, caption, string(raw), owner).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	phrase := add(account.ID, "Neon signs over a rainy street at night", "", "")
	spread := add(account.ID, "a cyclist", "Night Ride", "It is raining hard on empty streets.")
	tagged := add(account.ID, "umbrellas", "", "", "rain", "city street", "nighttime")
	most := add(account.ID, "a street market at night", "", "")
	add(account.ID, "a quiet night", "", "")
	add(account.ID, "at a street", "", "")
	add(other.ID, "a rainy street at night", "", "")
	late := add(account.ID, "night falls on the street in the rain", "", "")

	filter := listing.GalleryFilter{Search: "a rainy street at night", Ranked: listing.Ranks("a rainy street at night")}
	list := func(f listing.GalleryFilter) (ids []int64, close []int64) {
		t.Helper()
		// Two at a time, so an order must hold across pages.
		for offset := 0; ; offset += 2 {
			items, err := s.Listing.Gallery(ctx, account.ID, f, &listing.GalleryPosition{Offset: offset}, 2)
			if err != nil {
				t.Fatal(err)
			}
			for _, m := range items {
				ids = append(ids, m.ID)
				if m.Close {
					close = append(close, m.ID)
				}
			}
			if len(items) < 2 {
				return ids, close
			}
		}
	}
	if filter.Chronological() {
		t.Fatal("a ranked search pages by time")
	}
	for sort, want := range map[string][]int64{
		"newest": {phrase, late, tagged, spread, most},
		"oldest": {phrase, spread, tagged, late, most},
	} {
		filter.Sort = sort
		if got, close := list(filter); !slices.Equal(got, want) || !slices.Equal(close, []int64{most}) {
			t.Errorf("%s: %v with %v close, want %v", sort, got, close, want)
		}
	}
	star := "star"
	if _, _, err := s.Items.Rate(ctx, account.ID, tagged, &star); err != nil {
		t.Fatal(err)
	}
	filter.Sort = "starred"
	if got, _ := list(filter); !slices.Equal(got, []int64{phrase, tagged, late, spread, most}) {
		t.Errorf("liked first: %v", got)
	}
	for _, sort := range []string{"best", "shuffle"} {
		filter.Sort, filter.Seed = sort, "7"
		if got, _ := list(filter); len(got) != 5 || got[0] != phrase || got[4] != most {
			t.Errorf("%s: %v", sort, got)
		}
	}
	// What only counts or selects sees the same items, and exports page them by time.
	filter = listing.GalleryFilter{Search: filter.Search}
	if n, err := s.Listing.CountGallery(ctx, account.ID, filter); err != nil || n != 5 {
		t.Errorf("counted %d: %v", n, err)
	}
	if ids, err := s.Listing.GalleryIDs(ctx, account.ID, filter); err != nil || len(ids) != 5 {
		t.Errorf("selected %v: %v", ids, err)
	}
	if days, err := s.Listing.Timeline(ctx, account.ID, filter, time.UTC, "day"); err != nil || len(days) != 1 || days[0].Items != 5 {
		t.Errorf("days %v: %v", days, err)
	}
	if facets, err := s.Listing.Facets(ctx, account.ID, filter); err != nil || len(facets.Models) != 1 || facets.Models[0].Count != 5 {
		t.Errorf("facets %v: %v", facets.Models, err)
	}
	if got, err := s.Listing.Gallery(ctx, account.ID, filter, &listing.GalleryPosition{Time: 1004, ID: 1 << 40}, 9); err != nil || len(got) != 4 || got[0].ID != most {
		t.Errorf("by time: %v %v", got, err)
	}
	filter.Verdict, filter.Ranked = "star", true
	if got, _ := list(filter); !slices.Equal(got, []int64{tagged}) {
		t.Errorf("liked only: %v", got)
	}
	// Items asked for by ID, as Dream's discards are, rank too.
	filter = listing.GalleryFilter{Search: filter.Search, Ranked: true, Chosen: true, IDs: []int64{most, spread, phrase}}
	if got, _ := list(filter); !slices.Equal(got, []int64{phrase, spread, most}) {
		t.Errorf("among chosen: %v", got)
	}
}

// A search finds items by the names of their model, LoRAs and characters, and by those beside words.
func TestSearchFindsNames(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	account, err := s.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Models.ReplaceLibraryNames(ctx, []models.LibraryName{{Kind: "model", Alias: "krea-dev", ID: "krea-dev", Name: "Krea 2"}, {Kind: "lora", Alias: "wc.safetensors", ID: "wc", Name: "Watercolour Wash"}}); err != nil {
		t.Fatal(err)
	}
	err = s.Write(ctx, func(tx *sql.Tx) error {
		for i, model := range []string{"krea-dev", "other", "other", "other"} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,?,'image','m',64,64,0,'image/png','a harbour',?,?)`, i+1, account.ID, model, i+1); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media_loras VALUES (2,?1,'wc.safetensors');
			INSERT INTO characters(id,account_id,name,appearance) VALUES (5,?1,'Marlowe Finch','');
			INSERT INTO media_characters VALUES (3,5)`, account.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	for search, want := range map[string][]int64{
		"krea 2": {1}, "krea": {1}, "watercolour harbour": {2}, "watercolor": {2}, "marlowe": {3}, "harbour with Marlowe Finch": {3},
		"finches": {3}, "harbours": {4, 3, 2, 1}, "krea marlowe": {}, "the": {},
	} {
		items, err := s.Listing.Gallery(ctx, account.ID, listing.GalleryFilter{Search: search, Ranked: listing.Ranks(search)}, nil, 9)
		if err != nil {
			t.Fatal(err)
		}
		got := []int64{}
		for _, m := range items {
			got = append(got, m.ID)
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q found %v, want %v", search, got, want)
		}
	}
}

// One common word is never enough for a close match, and nor is half of what was asked for.
func TestCloseMatchesHoldMostWords(t *testing.T) {
	t.Parallel()
	for words, least := range map[int]int{2: 2, 3: 2, 4: 3, 5: 4, 6: 4, 7: 5, 9: 6, 12: 8} {
		if got := listing.Enough(words); got != least {
			t.Errorf("%s need %d, want %d", fmt.Sprint(words, " words"), got, least)
		}
	}
	for search, want := range map[string]bool{"harbour": false, "a harbour": false, "the harbour at": false, "night harbour": true, "harbour Harbour": false, "": false} {
		if listing.Ranks(search) != want {
			t.Errorf("%q ranks: %v", search, !want)
		}
	}
}

// A whole prompt pasted into search finds its item first, however many words it has.
func TestSearchFindsAPastedPrompt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	account, err := s.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	words := make([]string, 600)
	for i := range words {
		words[i] = fmt.Sprintf("word%03d", i)
	}
	pasted := strings.Join(words, " ")
	if err := s.Write(ctx, func(tx *sql.Tx) error {
		for i, prompt := range []string{pasted, strings.Join(words[:150], " "), strings.Join(words[:20], " ")} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image','m',64,64,0,'image/png',?,'flux-dev',?)`, account.ID, prompt, i+1); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	items, err := s.Listing.Gallery(ctx, account.ID, listing.GalleryFilter{Search: pasted, Ranked: true}, nil, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || items[0].Prompt != pasted || items[0].Close || !items[1].Close {
		t.Fatalf("found %d items", len(items))
	}
}
