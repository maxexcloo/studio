package models

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// ModelCapability reads the capabilities object of one model's last card Radiance listed, and the
// fewest pixels that card's metadata states, 0 for none.
func (s *Store) ModelCapability(ctx context.Context, model string) (card json.RawMessage, minPixels int, seen bool, err error) {
	var text sql.NullString
	err = s.db.ReadDB.QueryRowContext(ctx, "SELECT card,min_pixels FROM model_capabilities WHERE model=?", model).Scan(&text, &minPixels)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, false, nil
	}
	if err != nil || !text.Valid {
		return nil, 0, false, err
	}
	return json.RawMessage(text.String), minPixels, true, nil
}

// ModelMinPixels maps each model whose last card stated its fewest pixels to them.
func (s *Store) ModelMinPixels(ctx context.Context) (map[string]int, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT model,min_pixels FROM model_capabilities WHERE min_pixels>0")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	known := map[string]int{}
	for rows.Next() {
		var model string
		var pixels int
		if err := rows.Scan(&model, &pixels); err != nil {
			return nil, err
		}
		known[model] = pixels
	}
	return known, rows.Err()
}

// SaveModelMinPixels records the fewest pixels of models whose capabilities are recorded.
func (s *Store) SaveModelMinPixels(ctx context.Context, pixels map[string]int) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for model, least := range pixels {
			if _, err := tx.ExecContext(ctx, "UPDATE model_capabilities SET min_pixels=? WHERE model=?", least, model); err != nil {
				return err
			}
		}
		return nil
	})
}

// ModelCapabilities maps each model to the capabilities object of its last card Radiance listed,
// for checks that do not ask Radiance.
func (s *Store) ModelCapabilities(ctx context.Context) (map[string]json.RawMessage, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT model,card FROM model_capabilities")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	known := map[string]json.RawMessage{}
	for rows.Next() {
		var model string
		var card sql.NullString
		if err := rows.Scan(&model, &card); err != nil {
			return nil, err
		}
		if card.Valid {
			known[model] = json.RawMessage(card.String)
		}
	}
	return known, rows.Err()
}

// SaveModelCapabilities records the capabilities of cards Radiance listed, by model.
func (s *Store) SaveModelCapabilities(ctx context.Context, cards map[string]json.RawMessage) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for model, card := range cards {
			if _, err := tx.ExecContext(ctx, `INSERT INTO model_capabilities(model,card) VALUES (?,?)
				ON CONFLICT(model) DO UPDATE SET card=excluded.card`, model, string(card)); err != nil {
				return err
			}
		}
		return nil
	})
}
