package database

import (
	"database/sql"
	"encoding/json"
)

// Collect scans every row of rows with scan and closes rows. An empty result is an empty slice,
// not nil, so it encodes as [] rather than null.
func Collect[T any](rows *sql.Rows, scan func(*sql.Rows) (T, error)) ([]T, error) {
	defer rows.Close()
	items := []T{}
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// JSONIDs is ids as a query reads them with json_each.
func JSONIDs(ids []int64) string {
	b, _ := json.Marshal(ids)
	return string(b)
}
