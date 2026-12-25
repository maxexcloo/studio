package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// ModelCapability reads the capabilities object of one model's last card Radiance listed.
func (s *Store) ModelCapability(ctx context.Context, model string) (json.RawMessage, bool, error) {
	var card sql.NullString
	err := s.read.QueryRowContext(ctx, "SELECT card FROM model_capabilities WHERE model=?", model).Scan(&card)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil || !card.Valid {
		return nil, false, err
	}
	return json.RawMessage(card.String), true, nil
}

// ModelCapabilities maps each model to the capabilities object of its last card Radiance listed,
// for checks that do not ask Radiance.
func (s *Store) ModelCapabilities(ctx context.Context) (map[string]json.RawMessage, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT model,card FROM model_capabilities")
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
	return s.Write(ctx, func(tx *sql.Tx) error {
		for model, card := range cards {
			if _, err := tx.ExecContext(ctx, `INSERT INTO model_capabilities(model,card) VALUES (?,?)
				ON CONFLICT(model) DO UPDATE SET card=excluded.card`, model, string(card)); err != nil {
				return err
			}
		}
		return nil
	})
}
