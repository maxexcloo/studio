package radiance

import (
	"bytes"
	"context"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// LearnFleet stores the capabilities Radiance's fleet keeps for each model from when it last
// opened, including models /v1/models lists cold without them. It stands in until Radiance's
// cold cards carry their capabilities; remove it then.
func (c *Client) LearnFleet(ctx context.Context, db *store.Store) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var fleet struct {
		Models []struct {
			ID           string          `json:"id"`
			Adapter      bool            `json:"adapter"`
			Capabilities json.RawMessage `json:"capabilities"`
		} `json:"models"`
	}
	if err := c.json(ctx, "GET", "/admin/fleet", nil, &fleet); err != nil {
		return err
	}
	known, err := db.KnownModels(ctx)
	if err != nil {
		return err
	}
	learnt := map[string]json.RawMessage{}
	for _, model := range fleet.Models {
		if capabilities := present(model.Capabilities); !model.Adapter && model.ID != "" && capabilities != nil &&
			!bytes.Equal(capabilities, known[model.ID].Capabilities) {
			learnt[model.ID] = capabilities
		}
	}
	if len(learnt) == 0 {
		return nil
	}
	return db.SaveModelCapabilities(ctx, learnt)
}
