package store

import (
	"context"
	"encoding/json"
)

type View struct {
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	Filters json.RawMessage `json:"filters"`
	// Count is how many items the view keeps now.
	Count int `json:"count"`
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
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, v := range views {
		var filter GalleryFilter
		if err := json.Unmarshal(v.Filters, &filter); err != nil {
			return nil, err
		}
		if views[i].Count, err = s.CountGallery(ctx, account, filter); err != nil {
			return nil, err
		}
	}
	return views, nil
}

func (s *Store) PutView(ctx context.Context, account int64, v View) error {
	_, err := s.write.ExecContext(ctx, `INSERT INTO gallery_views VALUES (?,?,?,?)
			ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name,filters=excluded.filters`, account, v.ID, v.Name, string(v.Filters))
	return err
}

// ExcludeDisliked sets only a saved view's excludeDisliked filter.
func (s *Store) ExcludeDisliked(ctx context.Context, account int64, id string, exclude bool) error {
	_, err := s.write.ExecContext(ctx, `UPDATE gallery_views SET filters=iif(?, json_set(filters,'$.excludeDisliked',json('true')),
		json_remove(filters,'$.excludeDisliked')) WHERE account_id=? AND id=?`, exclude, account, id)
	return err
}

func (s *Store) DeleteView(ctx context.Context, account int64, id string) error {
	return s.write.QueryRowContext(ctx, "DELETE FROM gallery_views WHERE account_id=? AND id=? RETURNING id", account, id).Scan(&id)
}
