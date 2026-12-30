package models

import (
	"context"
	"maps"
)

// Withheld names a Library collection's records choosers and Studio's own choices leave out, unless
// something already uses one: those no administrator has reviewed (Unreviewed) and those turned off
// (Disabled).
func (s *Store) Withheld(ctx context.Context, kind string) (map[string]bool, error) {
	held, err := s.Unreviewed(ctx, kind)
	if err != nil {
		return nil, err
	}
	off, err := s.Disabled(ctx, kind)
	maps.Copy(held, off)
	return held, err
}

// Disabled names a Library collection's records an administrator turned off.
func (s *Store) Disabled(ctx context.Context, kind string) (map[string]bool, error) {
	return s.libraryIDs(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind=? AND data->>'$.enabled'=0", kind)
}

// Unreviewed names a Library collection's records no administrator has reviewed, which choosers
// and Studio's own choices leave out unless something already uses one. What has no record counts
// as reviewed.
func (s *Store) Unreviewed(ctx context.Context, kind string) (map[string]bool, error) {
	return s.libraryIDs(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind=? AND reviewed_at IS NULL", kind)
}

func (s *Store) libraryIDs(ctx context.Context, query, kind string) (map[string]bool, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, query, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		result[id] = true
	}
	return result, rows.Err()
}
