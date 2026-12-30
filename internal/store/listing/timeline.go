package listing

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
)

type GalleryPeriod struct {
	// Period is a day (2006-01-02), month (2006-01) or year (2006) in the reader's time zone, or undated.
	Period string `json:"period"`
	Items  int    `json:"items"`
}

var periodLengths = map[string]int{"day": 10, "month": 7, "year": 4}

// ValidPeriod reports whether period groups the timeline.
func ValidPeriod(period string) bool { return periodLengths[period] != 0 }

// Timeline counts the items a filter keeps per period, in the gallery's date order, undated last.
// SQLite groups by local date.
func (s *Store) Timeline(ctx context.Context, account int64, filter GalleryFilter, zone *time.Location, period string) ([]GalleryPeriod, error) {
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return nil, err
	}
	clause := strings.Join(where, " AND ")
	// The zone's offsets span the account's dated items, which the gallery's index reads from its ends
	// rather than by finding the filter's own.
	var first, last sql.NullInt64
	if err := s.db.ReadDB.QueryRowContext(ctx, `SELECT (SELECT min(created_at) FROM media WHERE account_id = ?1 AND (deleted_at IS NOT NULL) = 0 AND created_at > 0),
		(SELECT max(created_at) FROM media WHERE account_id = ?1 AND (deleted_at IS NOT NULL) = 0 AND created_at > 0)`, account).
		Scan(&first, &last); err != nil {
		return nil, err
	}
	offset := database.ZoneOffset(zone, "created_at", first, last)
	direction := "DESC"
	if filter.Sort == "oldest" {
		direction = "ASC"
	}
	rows, err := s.db.ReadDB.QueryContext(ctx, fmt.Sprintf(`SELECT CASE WHEN created_at <= 0 THEN 'undated'
		ELSE substr(date((created_at + %s) / 1000, 'unixepoch'), 1, %d) END AS period, count(*) FROM media WHERE %s
		GROUP BY 1 ORDER BY period = 'undated', period %s`, offset, periodLengths[period], clause, direction), args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (GalleryPeriod, error) {
		var p GalleryPeriod
		err := rows.Scan(&p.Period, &p.Items)
		return p, err
	})
}
