package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

type MediaMarks struct {
	Favourite  *bool   `json:"favourite,omitempty"`
	Viewed     *bool   `json:"viewed,omitempty"`
	Review     *string `json:"review,omitempty"`
	ReviewNote *string `json:"reviewNote,omitempty"`
}

func (s *Store) MarkMedia(ctx context.Context, account, id int64, marks MediaMarks) (Media, error) {
	return markMedia(ctx, s.write, account, id, marks)
}

func markMedia(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account, id int64, marks MediaMarks) (Media, error) {
	return scanMedia(db.QueryRowContext(ctx, `UPDATE media SET favourite=coalesce(?1,favourite),
		viewed_at=CASE ?2 WHEN true THEN coalesce(viewed_at,?3) WHEN false THEN NULL ELSE viewed_at END,
		review=coalesce(?4,review),review_note=coalesce(?5,review_note)
		WHERE account_id=?6 AND id=?7 AND deleted_at IS NULL RETURNING `+mediaColumns,
		marks.Favourite, marks.Viewed, time.Now().UnixMilli(), marks.Review, marks.ReviewNote, account, id))
}

type GalleryPeriod struct {
	// Period is a day (2006-01-02), month (2006-01) or year (2006) in the reader's time zone, or undated.
	Period string `json:"period"`
	Items  int    `json:"items"`
}

var periodLengths = map[string]int{"day": 10, "month": 7, "year": 4}

// ValidPeriod reports whether period groups the timeline.
func ValidPeriod(period string) bool { return periodLengths[period] != 0 }

// Timeline counts the items a filter keeps per period, in the gallery's date order, undated last.
// SQLite groups by local date: the zone's offsets over the items' span become one CASE.
func (s *Store) Timeline(ctx context.Context, account int64, filter GalleryFilter, zone *time.Location, period string) ([]GalleryPeriod, error) {
	where, args := galleryWhere(account, filter)
	clause := strings.Join(where, " AND ")
	var first, last sql.NullInt64
	if err := s.read.QueryRowContext(ctx, "SELECT min(created_at), max(created_at) FROM media WHERE created_at > 0 AND "+clause, args...).
		Scan(&first, &last); err != nil {
		return nil, err
	}
	offset := "0"
	if first.Valid {
		var changes string
		for at := time.UnixMilli(first.Int64).In(zone); ; {
			_, seconds := at.Zone()
			_, end := at.ZoneBounds()
			if end.IsZero() || end.UnixMilli() > last.Int64 {
				offset = fmt.Sprint(seconds * 1000)
				if changes != "" {
					offset = "CASE" + changes + " ELSE " + offset + " END"
				}
				break
			}
			changes += fmt.Sprintf(" WHEN created_at < %d THEN %d", end.UnixMilli(), seconds*1000)
			at = end
		}
	}
	direction := "DESC"
	if filter.Sort == "oldest" {
		direction = "ASC"
	}
	rows, err := s.read.QueryContext(ctx, fmt.Sprintf(`SELECT CASE WHEN created_at <= 0 THEN 'undated'
		ELSE substr(date((created_at + %s) / 1000, 'unixepoch'), 1, %d) END AS period, count(*) FROM media WHERE %s
		GROUP BY 1 ORDER BY period = 'undated', period %s`, offset, periodLengths[period], clause, direction), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []GalleryPeriod{}
	for rows.Next() {
		var p GalleryPeriod
		if err := rows.Scan(&p.Period, &p.Items); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

type FacetValue struct {
	Value string `json:"value"`
	Count int    `json:"count"`
}

// GalleryFacets lists what the filters can choose among the items a filter keeps, with counts.
type GalleryFacets struct {
	Models  []FacetValue `json:"models"`
	LoRAs   []FacetValue `json:"loras"`
	Tags    []FacetValue `json:"tags"`
	Sizes   []FacetValue `json:"sizes"`
	Aspects []FacetValue `json:"aspects"`
	Origins []FacetValue `json:"origins"`
}

// Facets keeps each result until the account's media revision moves. Reading the revision first
// means a kept result is never older than it. Collections and comparisons change apart from
// media, so facets filtered by them are always read afresh.
func (s *Store) Facets(ctx context.Context, account int64, filter GalleryFilter) (GalleryFacets, error) {
	var revision int64
	if err := s.read.QueryRowContext(ctx, "SELECT coalesce(max(revision), 0) FROM media_revisions WHERE account_id = ?", account).Scan(&revision); err != nil {
		return GalleryFacets{}, err
	}
	key, _ := json.Marshal(struct {
		Account int64
		Filter  GalleryFilter
	}{account, filter})
	keep := filter.Collection == "" && filter.Comparison == ""
	if hit, ok := s.facets.get(string(key)); ok && keep && hit.revision == revision {
		return hit.value, nil
	}
	out, err := s.readFacets(ctx, account, filter)
	if err == nil && keep {
		s.facets.put(string(key), revised[GalleryFacets]{revision, out})
	}
	return out, err
}

func (s *Store) readFacets(ctx context.Context, account int64, filter GalleryFilter) (GalleryFacets, error) {
	where, args := galleryWhere(account, filter)
	kept := "WITH kept AS (SELECT id, model, width, height, origin FROM media WHERE " + strings.Join(where, " AND ") + ") "
	sizes := "CASE WHEN width <= 0 OR height <= 0 THEN ''"
	for _, band := range GallerySizes {
		sizes += fmt.Sprintf(" WHEN max(width, height) BETWEEN %d AND %d THEN '%s'", band.Min, band.Max, band.ID)
	}
	aspects := "CASE WHEN width <= 0 OR height <= 0 THEN ''"
	for _, id := range slices.Sorted(maps.Keys(GalleryAspects)) {
		aspects += " WHEN " + GalleryAspects[id] + " THEN '" + id + "'"
	}
	out := GalleryFacets{Models: []FacetValue{}, LoRAs: []FacetValue{}, Tags: []FacetValue{}, Sizes: []FacetValue{}, Aspects: []FacetValue{}, Origins: []FacetValue{}}
	counts := map[*[]FacetValue]map[string]int{&out.Models: {}, &out.Sizes: {}, &out.Aspects: {}, &out.Origins: {}}
	scan := func(db interface {
		QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	}, query string, row func(*sql.Rows) error) error {
		rows, err := db.QueryContext(ctx, kept+query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := row(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	listed := func(target *[]FacetValue) func(*sql.Rows) error {
		return func(rows *sql.Rows) error {
			var v FacetValue
			err := rows.Scan(&v.Value, &v.Count)
			*target = append(*target, v)
			return err
		}
	}
	// Tags take longest, so they are counted beside the rest on another connection.
	tagged := make(chan error, 1)
	go func() {
		tagged <- scan(s.read, "SELECT t.tag, count(*) FROM kept JOIN media_tags t ON t.media_id = kept.id GROUP BY 1 ORDER BY 2 DESC, 1", listed(&out.Tags))
	}()
	err := s.Read(ctx, func(tx *sql.Tx) error {
		// One scan groups the plain columns; LoRAs and tags join their indexed tables.
		if err := scan(tx, "SELECT model, "+sizes+" END, "+aspects+" END, origin, count(*) FROM kept GROUP BY 1, 2, 3, 4",
			func(rows *sql.Rows) error {
				var model, size, aspect, origin string
				var n int
				if err := rows.Scan(&model, &size, &aspect, &origin, &n); err != nil {
					return err
				}
				for target, value := range map[*[]FacetValue]string{&out.Models: model, &out.Sizes: size, &out.Aspects: aspect, &out.Origins: origin} {
					if value != "" {
						counts[target][value] += n
					}
				}
				return nil
			}); err != nil {
			return err
		}
		return scan(tx, "SELECT l.name, count(*) FROM kept JOIN media_loras l ON l.media_id = kept.id GROUP BY 1 ORDER BY 2 DESC, 1", listed(&out.LoRAs))
	})
	if tagErr := <-tagged; err == nil {
		err = tagErr
	}
	sizeOrder := func(id string) int {
		return slices.IndexFunc(GallerySizes, func(band struct {
			ID       string
			Min, Max int
		}) bool {
			return band.ID == id
		})
	}
	for target, values := range counts {
		for value, n := range values {
			*target = append(*target, FacetValue{value, n})
		}
		slices.SortFunc(*target, func(a, b FacetValue) int {
			switch target {
			case &out.Models:
				return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
			case &out.Sizes:
				return cmp.Compare(sizeOrder(a.Value), sizeOrder(b.Value))
			}
			return cmp.Compare(a.Value, b.Value)
		})
	}
	return out, err
}

type Collection struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

func (s *Store) Collections(ctx context.Context, account int64) ([]Collection, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT c.id,c.name,count(m.id) FROM gallery_collections c
	   LEFT JOIN gallery_collection_media r ON r.account_id=c.account_id AND r.collection_id=c.id
	   LEFT JOIN media m ON m.id=r.media_id AND m.deleted_at IS NULL AND m.hidden=0
	   WHERE c.account_id=? GROUP BY c.id,c.name ORDER BY c.name,c.id`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Collection{}
	for rows.Next() {
		var c Collection
		if err := rows.Scan(&c.ID, &c.Name, &c.Count); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) SaveCollection(ctx context.Context, account int64, c Collection, ids *[]int64) (Collection, error) {
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO gallery_collections VALUES (?,?,?)
		   ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name`, account, c.ID, c.Name); err != nil {
			return err
		}
		if ids != nil {
			if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media WHERE account_id=? AND collection_id=?`, account, c.ID); err != nil {
				return err
			}
			raw, _ := json.Marshal(*ids)
			result, err := tx.ExecContext(ctx, `INSERT INTO gallery_collection_media
			   SELECT ?1,?2,m.id FROM json_each(?3) j JOIN media m ON m.id=j.value
			   WHERE m.account_id=?1 AND m.deleted_at IS NULL AND m.hidden=0`, account, c.ID, string(raw))
			if err != nil {
				return err
			}
			n, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if n != int64(len(*ids)) {
				return sql.ErrNoRows
			}
		}
		return countCollection(ctx, tx, account, &c)
	})
	return c, err
}

// ChangeCollectionMedia adds or removes ids in one transaction, leaving other members untouched.
// Adding refuses media the account cannot see; adding a member twice is harmless.
func (s *Store) ChangeCollectionMedia(ctx context.Context, account int64, id string, ids []int64, add bool) (Collection, error) {
	c := Collection{ID: id}
	raw, _ := json.Marshal(ids)
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT name FROM gallery_collections WHERE account_id=? AND id=?`, account, id).Scan(&c.Name); err != nil {
			return err
		}
		if add {
			var visible int
			if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM json_each(?2) j JOIN media m ON m.id=j.value
			   WHERE m.account_id=?1 AND m.deleted_at IS NULL AND m.hidden=0`, account, string(raw)).Scan(&visible); err != nil {
				return err
			}
			if visible != len(ids) {
				return sql.ErrNoRows
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO gallery_collection_media SELECT ?1,?2,j.value FROM json_each(?3) j
			   WHERE true ON CONFLICT DO NOTHING`, account, id, string(raw)); err != nil {
				return err
			}
		} else if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media
		   WHERE account_id=? AND collection_id=? AND media_id IN (SELECT value FROM json_each(?))`, account, id, string(raw)); err != nil {
			return err
		}
		return countCollection(ctx, tx, account, &c)
	})
	return c, err
}

func countCollection(ctx context.Context, tx *sql.Tx, account int64, c *Collection) error {
	return tx.QueryRowContext(ctx, `SELECT count(*) FROM gallery_collection_media r JOIN media m ON m.id=r.media_id
	   WHERE r.account_id=? AND r.collection_id=? AND m.deleted_at IS NULL AND m.hidden=0`, account, c.ID).Scan(&c.Count)
}

func (s *Store) DeleteCollection(ctx context.Context, account int64, id string) error {
	return s.write.QueryRowContext(ctx, `DELETE FROM gallery_collections WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}

// ReportMedia dislikes an item, records its issue and marks it reviewed, together.
func (s *Store) ReportMedia(ctx context.Context, account, id int64, issue string) (Media, error) {
	var item Media
	err := s.Write(ctx, func(tx *sql.Tx) error {
		disliked, reviewed := "dislike", "reviewed"
		if _, err := setVerdict(ctx, tx, account, id, &disliked); err != nil {
			return err
		}
		var err error
		if item, err = markMedia(ctx, tx, account, id, MediaMarks{Review: &reviewed}); err != nil {
			return err
		}
		item.Issue = issue
		_, err = tx.ExecContext(ctx, "UPDATE media SET issue=? WHERE id=?", issue, id)
		return err
	})
	return item, err
}
