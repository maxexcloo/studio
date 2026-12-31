package listing

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

var setOrders = map[string]string{
	"": "sets.latest DESC", "newest": "sets.latest DESC", "oldest": "sets.latest ASC", "most": "shown DESC, sets.latest DESC",
	"fewest": "shown ASC, sets.latest DESC", "name": "lower(name) ASC", "nameReverse": "lower(name) DESC",
}

// ValidSetSort reports whether sort orders sets.
func ValidSetSort(sort string) bool {
	_, ok := setOrders[sort]
	return ok
}

// setsFrom is the sets with an item the filter keeps, joined to each one's first item as f.
func (s *Store) setsFrom(ctx context.Context, account int64, filter *GalleryFilter) (string, []any, error) {
	where, args, err := s.galleryWhere(ctx, account, filter)
	if err != nil {
		return "", nil, err
	}
	// Single animations and edits belong to their parent item rather than standing as gallery runs;
	// trails (OriginRefPrefix != "") still list even when they have a single step.
	singleExcluded := ""
	if filter.OriginRefPrefix == "" {
		singleExcluded = " AND NOT (sets.members = 1 AND coalesce(f.action, '') IN ('animate', 'edit', 'video-edit', 'extend'))"
	}
	return `FROM sets LEFT JOIN media AS f ON f.id = sets.first_id
		WHERE sets.account_id = ? AND sets.members > 0` + singleExcluded + ` AND EXISTS (SELECT 1 FROM media INDEXED BY media_set WHERE media.set_id = sets.id AND ` + strings.Join(where, " AND ") + `)`,
		append([]any{account}, args...), nil
}

// Sets lists the sets with an item the filter keeps, in filter.Sort's order. Their times and covers
// are the whole set's visible items, which the sets table keeps; Most and Fewest rank by the count
// each one shows. A search of several words lists those with its best matches first.
func (s *Store) Sets(ctx context.Context, account int64, filter GalleryFilter, offset, limit int) ([]items.GallerySet, error) {
	from, args, err := s.setsFrom(ctx, account, &filter)
	if err != nil {
		return nil, err
	}
	best := ""
	if filter.found != nil && filter.found.ranks {
		for _, tier := range []uint8{tierPhrase, tierWhole} {
			best += "NOT EXISTS (SELECT 1 FROM media n INDEXED BY media_set WHERE n.set_id = sets.id AND n.id IN (SELECT value FROM json_each(?))), "
			args = append(args, filter.found.within(tier, tier))
		}
	}
	// Without statistics, SQLite may search each set's items by the filter's indexes instead of by set.
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT sets.id, sets.title, sets.notes, sets.origin_ref, coalesce(nullif(sets.title, ''), nullif(f.title, ''), f.prompt, '') AS name, coalesce(f.prompt, ''),
		(SELECT count(*) FROM media n INDEXED BY media_set WHERE n.set_id = sets.id AND (? = '' OR instr(',' || ? || ',', ',' || n.kind || ',') > 0) AND `+fmt.Sprintf(runMember, "n")+`) AS shown,
		EXISTS (SELECT 1 FROM media AS v WHERE v.set_id = sets.id AND v.kind = 'video' AND v.hidden = 0 AND v.deleted_at IS NULL),
		sets.latest, coalesce(sets.cover_id, 0), coalesce(f.origin, sets.origin), coalesce(f.origin_ref, ''), coalesce(f.origin_detail, ''), coalesce(f.model, ''), sets.pinned != 0
		`+from+`
		ORDER BY `+best+setOrders[filter.Sort]+`, sets.id LIMIT ? OFFSET ?`, append(append([]any{filter.Kind, filter.Kind}, args...), limit, offset)...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (items.GallerySet, error) {
		var set items.GallerySet
		err := rows.Scan(&set.ID, &set.Title, &set.Notes, &set.Run, &set.Name, &set.Prompt, &set.Members, &set.HasVideo, &set.Latest, &set.Cover, &set.Origin, &set.OriginRef, &set.OriginDetail, &set.Model, &set.Pinned)
		return set, err
	})
}
