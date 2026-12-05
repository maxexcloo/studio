package store

import (
	"context"
	"database/sql"
)

type SchemaVersions struct {
	Store   int            `json:"store"`
	Plugins map[string]int `json:"plugins"`
}

func (s *Store) SchemaVersions(ctx context.Context) (SchemaVersions, error) {
	out := SchemaVersions{Plugins: map[string]int{}}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&out.Store); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT plugin,version FROM plugin_migrations")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			var version int
			if err := rows.Scan(&name, &version); err != nil {
				return err
			}
			out.Plugins[name] = version
		}
		return rows.Err()
	})
	return out, err
}
