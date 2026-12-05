package store

import (
	"context"
	"database/sql"
	"encoding/json"
)

// KnownModel is what Studio last learnt of a model, for when Radiance lists it cold.
type KnownModel struct {
	// Capabilities is the capabilities object of the model's last resident card.
	Capabilities json.RawMessage
	// Kind is the kind a plugin's model entry names, for a model never seen resident.
	Kind string
	// Family is the model family a plugin's model entry names, as Radiance's cards name none.
	Family string
}

func (s *Store) KnownModels(ctx context.Context) (map[string]KnownModel, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT model,card,coalesce(fallback_kind,''),coalesce(family,'') FROM model_capabilities")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	known := map[string]KnownModel{}
	for rows.Next() {
		var model string
		var card sql.NullString
		k := KnownModel{}
		if err := rows.Scan(&model, &card, &k.Kind, &k.Family); err != nil {
			return nil, err
		}
		if card.Valid {
			k.Capabilities = json.RawMessage(card.String)
		}
		known[model] = k
	}
	return known, rows.Err()
}

// SaveModelCapabilities records the capabilities of resident cards, by model.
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
