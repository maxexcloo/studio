package store

import (
	"context"
	"encoding/json"
)

type View struct {
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	Filters json.RawMessage `json:"filters"`
}

func (s *Store) Views(ctx context.Context, account int64) ([]View, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT id,name,filters FROM gallery_views WHERE account_id=? ORDER BY name,id", account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	views := []View{}
	for rows.Next() {
		var v View
		var raw string
		if err := rows.Scan(&v.ID, &v.Name, &raw); err != nil {
			return nil, err
		}
		v.Filters = json.RawMessage(raw)
		views = append(views, v)
	}
	return views, rows.Err()
}

func (s *Store) PutView(ctx context.Context, account int64, v View) error {
	_, err := s.write.ExecContext(ctx, `INSERT INTO gallery_views VALUES (?,?,?,?)
			ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name,filters=excluded.filters`, account, v.ID, v.Name, string(v.Filters))
	return err
}

func (s *Store) DeleteView(ctx context.Context, account int64, id string) error {
	return s.write.QueryRowContext(ctx, "DELETE FROM gallery_views WHERE account_id=? AND id=? RETURNING id", account, id).Scan(&id)
}
