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

// FleetModel is one row of Radiance's fleet: its state, the requests it is running and the requests
// waiting for it to open, with what it waits for.
type FleetModel struct {
	ID string `json:"id"`
	// An adapter repeats its parent's queue and runs under its parent's leases.
	Adapter bool `json:"adapter"`
	// File is the base name of the model's file, which its ID need not match.
	File       string   `json:"file"`
	Aliases    []string `json:"aliases"`
	State      string   `json:"state"`
	InFlight   int      `json:"in_flight"`
	Waiting    int      `json:"waiting"`
	WaitingFor string   `json:"waiting_for"`
	// TP is how many cards the model spans while resident.
	TP int `json:"tp"`
	// Charge is what the model holds on each of its cards, known once it has loaded.
	Charge int64 `json:"charge_bytes_per_card"`
}

// FleetCard is one accelerator in Radiance's fleet and the memory it has free.
type FleetCard struct {
	Card      int   `json:"card"`
	FreeBytes int64 `json:"free_bytes"`
}

// Fleet is Radiance's fleet as /admin/fleet reports it: its models and its cards.
type Fleet struct {
	Models []FleetModel `json:"models"`
	Cards  []FleetCard  `json:"cards"`
}

// FleetLoad reads what every model in Radiance's fleet is doing, for every client, from
// /admin/fleet, which Studio's key reads as an operator.
func (c *Client) FleetLoad(ctx context.Context) (Fleet, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var fleet Fleet
	err := c.json(ctx, "GET", "/admin/fleet", nil, &fleet)
	return fleet, err
}
