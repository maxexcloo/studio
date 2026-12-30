package database

import (
	"database/sql"
	"fmt"
	"time"
)

// ZoneOffset is SQL for the milliseconds a zone is ahead of UTC at column's time: the zone's
// offsets from first to last become one CASE.
func ZoneOffset(zone *time.Location, column string, first, last sql.NullInt64) string {
	if !first.Valid {
		return "0"
	}
	var changes string
	for at := time.UnixMilli(first.Int64).In(zone); ; {
		_, seconds := at.Zone()
		_, end := at.ZoneBounds()
		if end.IsZero() || end.UnixMilli() > last.Int64 {
			if changes == "" {
				return fmt.Sprint(seconds * 1000)
			}
			return fmt.Sprintf("CASE%s ELSE %d END", changes, seconds*1000)
		}
		changes += fmt.Sprintf(" WHEN %s < %d THEN %d", column, end.UnixMilli(), seconds*1000)
		at = end
	}
}
