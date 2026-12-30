package fleet

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Rows are the fleet rows a request for model reaches: the model's by ID or alias, else
// its pool members'.
func Rows(fleet radiance.Fleet, cards map[string]radiance.Model, model string) []radiance.FleetModel {
	ids := append([]string{model}, cards[model].Pool...)
	var rows []radiance.FleetModel
	for _, m := range fleet.Models {
		if !m.Adapter && slices.ContainsFunc(ids, func(id string) bool { return m.ID == id || slices.Contains(m.Aliases, id) }) {
			rows = append(rows, m)
		}
	}
	return rows
}

func Resident(m radiance.FleetModel) bool { return m.State == "resident" }

// Cards reads Radiance's model cards by ID, each that states no capabilities with those Radiance
// last listed for it.
func Cards(ctx context.Context, client *radiance.Client) (map[string]radiance.Model, error) {
	raw, err := client.Models(ctx)
	if err != nil {
		return nil, err
	}
	var catalogue struct{ Data []json.RawMessage }
	if err := json.Unmarshal(raw, &catalogue); err != nil {
		return nil, err
	}
	cards := map[string]radiance.Model{}
	for _, raw := range catalogue.Data {
		card := radiance.Model{Card: raw}
		if err := json.Unmarshal(raw, &card); err != nil {
			return nil, err
		}
		cards[card.ID] = card
	}
	if client.Fits != nil {
		recallCapabilities(ctx, client.Fits, cards)
	}
	return cards, nil
}

// recallCapabilities gives each card that states no capabilities those Radiance last listed for it,
// as the catalogue does (radiance.Model.Recall).
func recallCapabilities(ctx context.Context, db *models.Store, cards map[string]radiance.Model) {
	var known map[string]json.RawMessage
	for id, card := range cards {
		if card.Stated() {
			continue
		}
		if known == nil {
			var err error
			if known, err = db.ModelCapabilities(ctx); err != nil {
				return
			}
		}
		if card.Recall(known[id]) {
			cards[id] = card
		}
	}
}
