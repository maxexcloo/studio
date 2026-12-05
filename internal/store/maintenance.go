package store

import (
	"context"
	"database/sql"
)

// UnfinishedCount counts queued, running and cancelling jobs.
func (s *Store) UnfinishedCount(ctx context.Context) (int, error) {
	var n int
	err := s.read.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE status IN ('queued','running','cancelling')").Scan(&n)
	return n, err
}

type SchemaVersions struct {
	Store   int            `json:"store"`
	Plugins map[string]int `json:"plugins"`
}

func (s *Store) SchemaVersions(ctx context.Context) (SchemaVersions, error) {
	out := SchemaVersions{Plugins: map[string]int{}}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT scope,count(*) FROM schema_migrations GROUP BY scope")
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
			if name == "" {
				out.Store = version
			} else {
				out.Plugins[name] = version
			}
		}
		return rows.Err()
	})
	return out, err
}
