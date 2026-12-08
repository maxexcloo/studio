package radiance

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"
)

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

// ModelAction asks Radiance's fleet to load, park, unload, pin or unpin a model. A load answers
// once Radiance has started it; /admin/fleet shows when it is resident.
func (c *Client) ModelAction(ctx context.Context, name, action string) error {
	path := "/admin/models/" + url.PathEscape(name) + "/" + url.PathEscape(action)
	if action == "load" {
		path += "?wait=0"
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), 5*time.Minute)
	defer cancel()
	body, err := c.request(ctx, http.MethodPost, path, []byte("{}"))
	if err == nil {
		body.Close()
	}
	return err
}

// CheckFleet asks Radiance whether it would accept text as its fleet file, changing nothing. An
// older Radiance without the check answers 404, which passes: its reload still refuses a bad file.
func (c *Client) CheckFleet(ctx context.Context, text string) error {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), LoadWait)
	defer cancel()
	body, err := c.send(ctx, http.MethodPost, "/admin/reload/check", "application/yaml", []byte(text))
	var refusal *HTTPError
	if errors.As(err, &refusal) && refusal.Status == http.StatusNotFound {
		return nil
	}
	if err == nil {
		body.Close()
	}
	return err
}

// Reload has Radiance read its fleet file again; it refuses a bad file and keeps the fleet it has.
func (c *Client) Reload(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), LoadWait)
	defer cancel()
	body, err := c.request(ctx, http.MethodPost, "/admin/reload", []byte("{}"))
	if err == nil {
		body.Close()
	}
	return err
}
