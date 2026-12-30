package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store/database"
	"golang.org/x/sync/errgroup"
)

// A typed search needs no model (the owner's decision, 29 December 2026): it matches the words Studio
// keeps with each item, which are its prompt, title, notes, caption and tags, in the media_search
// index, and the names of its model, LoRAs and characters. Its words match in any order, whatever
// their endings and beside small words, and one the gallery holds nowhere counts as misspelt.
//
// What it finds falls in tiers: items holding the words as typed, one after another; then those
// holding every word; then close ones, holding at least two thirds of three or more words, those
// missing fewest first. A chosen sort orders each tier, so the best matches always lead. A single
// word has one tier and lists as any gallery does.

const (
	tierPhrase uint8 = 1 + iota
	tierWhole
	// Each word missing puts an item a tier further down.
)

// found is what a search finds, in every account and whatever the other filters.
type found struct {
	// ids are the items found, in order, and tiers each one's.
	ids   []int64
	tiers []uint8
	// counts are how many items each tier holds.
	counts [math.MaxUint8 + 1]int
	// ranks is whether there can be more than one tier.
	ranks bool
}

// tier is an item's, or 0 for one not found.
func (f *found) tier(id int64) uint8 {
	if f == nil {
		return 0
	}
	at, ok := slices.BinarySearch(f.ids, id)
	if !ok {
		return 0
	}
	return f.tiers[at]
}

func (f *found) close(id int64) bool { return f.tier(id) > tierWhole }

// within lists the items of the tiers from best to worst, as a JSON array for SQL.
func (f *found) within(best, worst uint8) string {
	ids := []int64{}
	for i, at := range f.tiers {
		if at >= best && at <= worst {
			ids = append(ids, f.ids[i])
		}
	}
	raw, _ := json.Marshal(ids)
	return string(raw)
}

// rank puts the best tiers first, keeping the order within each. What an order kept from before no
// longer holds the words goes last.
func (f *found) rank(order []int64) []int64 {
	var tiers [math.MaxUint8 + 1][]int64
	for _, id := range order {
		tier := f.tier(id)
		tiers[tier] = append(tiers[tier], id)
	}
	return slices.Concat(append(tiers[1:], tiers[0])...)
}

// find reads what the filter's search finds, once.
func (s *Store) find(ctx context.Context, account int64, filter *GalleryFilter) error {
	if filter.found != nil || strings.TrimSpace(filter.Search) == "" {
		return nil
	}
	words, signs, whole := searchTerms(filter.Search)
	names, err := s.searchNames(ctx, account)
	if err != nil {
		return err
	}
	holding := make([][]int64, len(words)+len(signs))
	group, gctx := errgroup.WithContext(ctx)
	// A few at a time leave the other reads their connections.
	group.SetLimit(4)
	for i := range holding {
		group.Go(func() (err error) {
			if i < len(words) {
				holding[i], err = s.findWord(gctx, account, *filter, words[i], names)
			} else {
				holding[i], err = s.matching(gctx, phrase(signs[i-len(words)])+"*")
			}
			return err
		})
	}
	if err := group.Wait(); err != nil {
		return err
	}
	count, total := 0, 0
	for i, ids := range holding {
		// The index leaves out most signs, such as + and —, so one counts only if it holds it.
		if i < len(words) || len(ids) > 0 {
			count++
		}
		// An item holds a word once, however many of its names do.
		slices.Sort(ids)
		holding[i] = slices.Compact(ids)
		total += len(holding[i])
	}
	held := make([]int64, 0, total)
	for _, ids := range holding {
		held = append(held, ids...)
	}
	if len(holding) > 1 {
		slices.Sort(held)
	}
	out := &found{ranks: len(words) > 1}
	least := count
	if out.ranks {
		least = enough(count)
	}
	// An item is there once for each word it holds.
	for from := 0; from < len(held); {
		id, n := held[from], 1
		for from+n < len(held) && held[from+n] == id {
			n++
		}
		from += n
		if n >= least {
			out.ids, out.tiers = append(out.ids, id), append(out.tiers, tierWhole+uint8(count-n))
		}
	}
	if whole != "" {
		word := newSearched(whole)
		ids, err := s.matching(ctx, word.match())
		if err != nil {
			return err
		}
		named, err := s.named(ctx, account, *filter, names, word.names)
		if err != nil {
			return err
		}
		for _, id := range append(ids, named...) {
			if at, ok := slices.BinarySearch(out.ids, id); ok && out.tiers[at] == tierWhole {
				out.tiers[at] = tierPhrase
			}
		}
	}
	for _, tier := range out.tiers {
		out.counts[tier]++
	}
	filter.found = out
	return nil
}

// matching lists the items of every account the index matches.
func (s *Store) matching(ctx context.Context, match string) ([]int64, error) {
	return s.Items.ListIDs(ctx, "SELECT rowid FROM media_search WHERE media_search MATCH ?", match)
}

// findWord lists the items holding a word, or, where none does, the words it is within its typos of.
func (s *Store) findWord(ctx context.Context, account int64, filter GalleryFilter, word searched, names []searchName) ([]int64, error) {
	ids, err := s.matching(ctx, word.match())
	if err != nil {
		return nil, err
	}
	named, err := s.named(ctx, account, filter, names, word.names)
	if ids = append(ids, named...); err != nil || len(ids) > 0 {
		return ids, err
	}
	typos, n := allowedTypos(word.text), utf8.RuneCountInString(word.text)
	if typos == 0 {
		return nil, nil
	}
	rows, err := s.ReadDB.QueryContext(ctx, "SELECT term FROM media_search_vocab WHERE length(term) BETWEEN ? AND ? AND typo(?, term)", n-typos, n+typos, word.text)
	if err != nil {
		return nil, err
	}
	near, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var term string
		err := rows.Scan(&term)
		return phrase(term), err
	})
	if err != nil {
		return nil, err
	}
	if len(near) > 0 {
		if ids, err = s.matching(ctx, strings.Join(near, " OR ")); err != nil {
			return nil, err
		}
	}
	named, err = s.named(ctx, account, filter, names, func(name []string) bool {
		return slices.ContainsFunc(name, func(token string) bool {
			return typoDistance([]rune(word.text), []rune(token)) <= typos
		})
	})
	return append(ids, named...), err
}

// searchName is a name a search can find items by: the alias or ID they hold it as, and its words.
type searchName struct {
	kind, key string
	words     []string
}

// searchNames are the names of the models and LoRAs the library knows and of the account's characters.
func (s *Store) searchNames(ctx context.Context, account int64) ([]searchName, error) {
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT kind, alias, coalesce(nullif(name, ''), id) FROM library_names
		UNION ALL SELECT 'character', id, name FROM characters WHERE account_id = ?`, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (searchName, error) {
		var n searchName
		var name string
		err := rows.Scan(&n.kind, &n.key, &name)
		n.words = tokens(name)
		return n, err
	})
}

// named lists the items made with a model or LoRA, or showing a character, whose name holds what is
// looked for.
func (s *Store) named(ctx context.Context, account int64, filter GalleryFilter, names []searchName, holds func([]string) bool) ([]int64, error) {
	keys := map[string][]string{}
	for _, name := range names {
		if holds(name.words) {
			keys[name.kind] = append(keys[name.kind], name.key)
		}
	}
	// Models have no index of their own: listed items are read from the listing's, and others, which
	// only the filters that name them list, from the table.
	among, args := "hidden = 0 AND (deleted_at IS NOT NULL) = 0", []any{}
	if len(filter.IDs) > 0 {
		chosen, _ := json.Marshal(filter.IDs)
		among, args = "id IN (SELECT value FROM json_each(?))", []any{string(chosen)}
	} else if filter.Upscales {
		among = "deleted_at IS NULL"
	}
	var out []int64
	for kind, query := range map[string]string{
		"model":     "SELECT id FROM media WHERE account_id = ? AND model IN (SELECT value FROM json_each(?)) AND " + among,
		"lora":      "SELECT media_id FROM media_loras WHERE account_id = ? AND name IN (SELECT value FROM json_each(?))",
		"character": "SELECT media_id FROM shown_characters JOIN characters c ON c.id = character_id WHERE c.account_id = ? AND character_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))",
	} {
		if len(keys[kind]) == 0 {
			continue
		}
		raw, _ := json.Marshal(keys[kind])
		values := []any{account, string(raw)}
		if kind == "model" {
			values = append(values, args...)
		}
		ids, err := s.Items.ListIDs(ctx, query, values...)
		if err != nil {
			return nil, err
		}
		out = append(out, ids...)
	}
	return out, nil
}
