// Package listing holds how the gallery is read: which items a filter, a search or a view finds, in what
// order and on which page, and how many there are of each kind and time. Of what it reads, it writes
// only the collections and views people save.
package listing

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Store is the lists of what the database holds.
type Store struct {
	db     *database.DB
	items  *items.Store
	models *models.Store

	shuffles *recent[[]int64]
	// RankBest orders an account's items, given newest first, for the best sort; nil leaves them so.
	RankBest func(ctx context.Context, account int64, ids []int64) ([]int64, error)
	facets   *recent[revised[GalleryFacets]]
	// counting is held by each query counting a facet, so they take at most half the read connections.
	counting chan struct{}
}

// New is the lists of db's items, by what models are called.
func New(db *database.DB, items *items.Store, models *models.Store) *Store {
	return &Store{db: db, items: items, models: models, shuffles: newRecent[[]int64](16), facets: newRecent[revised[GalleryFacets]](32), counting: make(chan struct{}, 6)}
}

// GalleryPosition continues a page: by time and ID for chronological sorts, otherwise by offset.
type GalleryPosition struct {
	Time   int64
	ID     int64
	Offset int
}

// ParseGalleryCursor reads a page's cursor: an offset, or time.id for chronological sorts.
func ParseGalleryCursor(raw string, chronological bool) (*GalleryPosition, bool) {
	if raw == "" {
		return nil, true
	}
	if !chronological {
		n, err := strconv.Atoi(raw)
		return &GalleryPosition{Offset: n}, err == nil && n > 0
	}
	created, id, ok := strings.Cut(raw, ".")
	date, e1 := strconv.ParseInt(created, 10, 64)
	n, e2 := strconv.ParseInt(id, 10, 64)
	return &GalleryPosition{Time: date, ID: n}, ok && e1 == nil && e2 == nil && n > 0
}

// NextGalleryCursor continues after a page of limit items read from cursor.
func NextGalleryCursor(last items.Media, cursor *GalleryPosition, limit int, chronological bool) string {
	if chronological {
		return strconv.FormatInt(last.CreatedAt, 10) + "." + strconv.FormatInt(last.ID, 10)
	}
	offset := 0
	if cursor != nil {
		offset = cursor.Offset
	}
	return strconv.Itoa(offset + limit)
}

func (s *Store) Gallery(ctx context.Context, account int64, filter GalleryFilter, cursor *GalleryPosition, limit int) ([]items.Media, error) {
	if err := s.find(ctx, account, &filter); err != nil {
		return nil, err
	}
	items, err := s.gallery(ctx, account, filter, cursor, limit)
	for i, m := range items {
		why := filter.Discards[m.ID]
		items[i].Discard, items[i].Fault = why.Reason, why.Fault
		items[i].Close = filter.found.close(m.ID)
	}
	if err != nil || !filter.Folded && !filter.Chats && !filter.Comparisons {
		return items, err
	}
	if filter.Comparisons {
		return items, s.comparisonStacks(ctx, items)
	}
	if filter.Chats {
		return items, s.chatStacks(ctx, account, items)
	}
	sets := make([]int64, 0, len(items))
	for _, m := range items {
		if m.SetID != nil {
			sets = append(sets, *m.SetID)
		}
	}
	raw, _ := json.Marshal(sets)
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT n.set_id, n.kind, count(*) FROM media n INDEXED BY media_set
		WHERE n.set_id IN (SELECT value FROM json_each(?)) AND `+fmt.Sprintf(runMember, "n")+` GROUP BY 1, 2`, string(raw))
	if err != nil {
		return nil, err
	}
	type run struct {
		set  int64
		kind string
	}
	counts := map[run]int{}
	defer rows.Close()
	for rows.Next() {
		var r run
		var n int
		if err := rows.Scan(&r.set, &r.kind, &n); err != nil {
			return nil, err
		}
		counts[r] = n
	}
	for i, m := range items {
		if m.SetID != nil {
			items[i].Stack = counts[run{*m.SetID, m.Kind}]
		}
	}
	return items, rows.Err()
}

func (s *Store) gallery(ctx context.Context, account int64, filter GalleryFilter, cursor *GalleryPosition, limit int) ([]items.Media, error) {
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return nil, err
	}
	clause := strings.Join(where, " AND ")
	offset := 0
	if cursor != nil {
		offset = cursor.Offset
	}
	switch {
	case filter.Ranked && filter.found != nil:
		return s.galleryOrdered(ctx, account, filter, clause, args, offset, limit)
	case len(filter.IDs) > 0:
		ids, _ := json.Marshal(filter.IDs)
		return s.items.Rows(ctx, "SELECT "+items.PagedColumns+" FROM media JOIN json_each(?) rank ON rank.value = media.id"+items.Joins+" WHERE "+clause+
			" ORDER BY rank.key LIMIT ? OFFSET ?", append(append([]any{string(ids)}, args...), limit, offset)...)
	case filter.Sort == "starred":
		return s.galleryPage(ctx, clause, args, "verdict = 'star' DESC, created_at DESC, id DESC", nil, limit, offset)
	case filter.Sort == "best", filter.Sort == "shuffle":
		return s.galleryOrdered(ctx, account, filter, clause, args, offset, limit)
	}
	if filter.found != nil {
		ids, err := s.foundIDs(ctx, account, filter, tierPhrase, math.MaxUint8, cursor, limit)
		if err != nil {
			return nil, err
		}
		page, _ := json.Marshal(ids)
		return s.items.Rows(ctx, "SELECT "+items.PagedColumns+" FROM media JOIN json_each(?) rank ON rank.value = media.id"+items.Joins+" ORDER BY rank.key", string(page))
	}
	direction, comparison := " DESC", "<"
	if filter.Sort == "oldest" {
		direction, comparison = " ASC", ">"
	}
	if cursor != nil && cursor.ID > 0 {
		clause += " AND (created_at, id) " + comparison + " (?, ?)"
		args = append(args, cursor.Time, cursor.ID)
	}
	return s.items.Rows(ctx, items.SelectPage+" WHERE "+clause+
		" ORDER BY created_at"+direction+", id"+direction+" LIMIT ?", append(args, limit)...)
}

// galleryOrdered reads one page of an order that is worked out in Go: Best First's, Shuffle's, or
// any sort's with a search's best matches first.
func (s *Store) galleryOrdered(ctx context.Context, account int64, filter GalleryFilter, clause string, args []any, offset, limit int) ([]items.Media, error) {
	var ranked, order []int64
	var err error
	kept := len(filter.IDs) == 0 && (filter.Sort == "best" || filter.Sort == "shuffle")
	if kept {
		read := s.shuffleOrder
		if filter.Sort == "best" {
			read = s.bestOrder
		}
		if order, err = read(ctx, account, filter, clause, args); err != nil {
			return nil, err
		}
		ranked = order
		if filter.Ranked && filter.found != nil {
			ranked = filter.found.rank(order)
		}
	} else {
		// Tier by tier, no further than the page's end.
		for tier := tierPhrase; tier > 0 && len(ranked) < offset+limit; tier++ {
			if filter.found.counts[tier] == 0 {
				continue
			}
			ids, err := s.foundIDs(ctx, account, filter, tier, tier, nil, offset+limit-len(ranked))
			if err != nil {
				return nil, err
			}
			ranked = append(ranked, ids...)
		}
	}
	if offset >= len(ranked) {
		return []items.Media{}, nil
	}
	page := filter
	page.IDs, page.Sort, page.Ranked = ranked[offset:min(len(ranked), offset+limit)], "", false
	// The order holds only what the search found.
	page.Search, page.found = "", nil
	items, err := s.gallery(ctx, account, page, nil, limit)
	if err != nil || len(items) == len(page.IDs) {
		return items, err
	}
	if !kept {
		// Something left between the two reads.
		return s.gallery(ctx, account, filter, &GalleryPosition{Offset: offset}, limit)
	}
	// What left the gallery since leaves the order too, so a page is short only at the end.
	listed := map[int64]bool{}
	for _, m := range items {
		listed[m.ID] = true
	}
	gone := map[int64]bool{}
	for _, id := range page.IDs {
		gone[id] = !listed[id]
	}
	s.shuffles.put(shuffleKey(account, filter), slices.DeleteFunc(slices.Clone(order), func(id int64) bool { return gone[id] }))
	return s.gallery(ctx, account, filter, &GalleryPosition{Offset: offset}, limit)
}

// manyFound is how many items a search finds before it is quicker to read what the other filters
// list and pass over the rest than to have SQLite look each one up.
const manyFound = 4000

// foundIDs lists up to limit of what a search found in the tiers from best to worst that the filter
// keeps, from cursor on, in the order of the IDs it lists or of a sort SQLite can give. Reading the
// IDs alone first spares a search sorting whole rows.
func (s *Store) foundIDs(ctx context.Context, account int64, filter GalleryFilter, best, worst uint8, cursor *GalleryPosition, limit int) ([]int64, error) {
	found, count := filter.found, 0
	for _, n := range found.counts[best : int(worst)+1] {
		count += n
	}
	filter.found = nil
	where, args := filterWhere(account, filter)
	from, order := "media", "created_at DESC, id DESC"
	switch {
	case len(filter.IDs) > 0:
		ids, _ := json.Marshal(filter.IDs)
		from, order, args = "media JOIN json_each(?) rank ON rank.value = media.id", "rank.key", append([]any{string(ids)}, args...)
	case filter.Sort == "oldest":
		order = "created_at, id"
	case filter.Sort == "starred":
		order = "verdict = 'star' DESC, " + order
	}
	if cursor != nil && cursor.ID > 0 {
		comparison := "<"
		if filter.Sort == "oldest" {
			comparison = ">"
		}
		where, args = append(where, "(created_at, media.id) "+comparison+" (?, ?)"), append(args, cursor.Time, cursor.ID)
	}
	if count <= manyFound {
		where, args = append(where, "media.id IN (SELECT value FROM json_each(?))"), append(args, found.within(best, worst))
	}
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT media.id FROM "+from+" WHERE "+strings.Join(where, " AND ")+" ORDER BY "+order, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []int64{}
	for len(out) < limit && rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if tier := found.tier(id); tier >= best && tier <= worst {
			out = append(out, id)
		}
	}
	return out, rows.Err()
}

// galleryPage reads one page of a sort that can't page by time. It orders and pages the IDs
// alone, then reads the page's columns, so the sort never carries every row's columns.
func (s *Store) galleryPage(ctx context.Context, clause string, args []any, order string, orderArgs []any, limit, offset int) ([]items.Media, error) {
	args = append(append(append(args, orderArgs...), limit, offset), orderArgs...)
	return s.items.Rows(ctx, items.SelectPage+" WHERE id IN (SELECT id FROM media WHERE "+clause+
		" ORDER BY "+order+" LIMIT ? OFFSET ?) ORDER BY "+order, args...)
}

// GalleryIDs lists every item the filter matches, in no order, such as for selecting them all.
func (s *Store) GalleryIDs(ctx context.Context, account int64, filter GalleryFilter) ([]int64, error) {
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return nil, err
	}
	return s.mediaIDs(ctx, "SELECT id FROM media WHERE "+strings.Join(where, " AND "), args...)
}

// CountGallery counts the items a filter keeps.
func (s *Store) CountGallery(ctx context.Context, account int64, filter GalleryFilter) (int, error) {
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return 0, err
	}
	var n int
	err = s.db.ReadDB.QueryRowContext(ctx, "SELECT count(*) FROM media WHERE "+strings.Join(where, " AND "), args...).Scan(&n)
	return n, err
}

func (s *Store) mediaIDs(ctx context.Context, query string, args ...any) ([]int64, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}
