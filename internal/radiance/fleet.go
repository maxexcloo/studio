package radiance

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/wording"
)

// FleetModel is one row of Radiance's fleet: its state, the requests it is running and the requests
// waiting for it to open, with what it waits for.
type FleetModel struct {
	ID string `json:"id"`
	// An adapter repeats its parent's queue and runs under its parent's leases.
	Adapter bool `json:"adapter"`
	// File is the base name of the model's file, which its ID need not match.
	File    string   `json:"file"`
	Aliases []string `json:"aliases"`
	State   string   `json:"state"`
	// ErrorCode is why a failed model failed, one of the load failure codes.
	ErrorCode string `json:"error_code"`
	// Error is what went wrong in Radiance's own words, for its administrator rather than a person.
	Error    string `json:"error"`
	InFlight int    `json:"in_flight"`
	Waiting  int    `json:"waiting"`
	// WaitingFor is what a model waiting for room lacks: "accelerator" or "host memory".
	WaitingFor string `json:"waiting_for"`
	// Doing is what Radiance is doing with the model now: loading, restoring, leaving, unloading,
	// filling or yielding; empty while nothing. A model being restored has the state loading.
	Doing  string `json:"doing"`
	Pinned bool   `json:"pinned"`
	// MaxNumSeqs is how many requests the model runs at once, 0 until Radiance knows.
	MaxNumSeqs int `json:"max_num_seqs"`
	// TP is how many cards the model spans while resident.
	TP int `json:"tp"`
	// Cards are the cards the model is on, stated only while it is resident or parked.
	Cards []int `json:"cards"`
	// Charge is what the model holds on each of its cards, known once it has loaded.
	Charge int64 `json:"charge_bytes_per_card"`
	// VRAMByCard is what the model holds on each card now, by card number, whatever its state.
	VRAMByCard map[string]int64 `json:"vram_bytes_by_card"`
	// LoadProgress is how far a loading model has got; nil while it isn't loading.
	LoadProgress *LoadProgress `json:"load_progress"`
	// LoadSeconds, ParkSeconds and RestoreSeconds are how long the model's last load, park and
	// return from parking took; zero before its first.
	LoadSeconds    float64 `json:"load_seconds"`
	ParkSeconds    float64 `json:"park_seconds"`
	RestoreSeconds float64 `json:"restore_seconds"`
	// TextServer marks a model served by the separate radiance.text-url server rather than the
	// media server, so background pacing does not block text work on media GPU activity.
	TextServer bool `json:"-"`
}

// LoadProgress is a loading model's phase (preparing, reading or starting) and, once its read is
// planned, how much of its weights it has read.
type LoadProgress struct {
	Phase      string `json:"phase"`
	ReadBytes  int64  `json:"read_bytes"`
	TotalBytes int64  `json:"total_bytes"`
}

// FleetCard is one accelerator in Radiance's fleet and the memory it holds.
type FleetCard struct {
	Card       int   `json:"card"`
	FreeBytes  int64 `json:"free_bytes"`
	TotalBytes int64 `json:"vram_bytes"`
}

// VRAM is what the model holds on every card now.
func (m FleetModel) VRAM() int64 {
	var held int64
	for _, bytes := range m.VRAMByCard {
		held += bytes
	}
	return held
}

// Fleet is Radiance's fleet as /admin/fleet reports it: its models and its cards.
type Fleet struct {
	Version string       `json:"version"`
	Models  []FleetModel `json:"models"`
	Cards   []FleetCard  `json:"cards"`
}

// Fits reports whether model id would load into free memory, evicting nothing: Radiance knows
// what it holds on each card, and enough cards have that free.
func (f Fleet) Fits(id string) bool {
	i := slices.IndexFunc(f.Models, func(m FleetModel) bool { return m.ID == id })
	if i < 0 || f.Models[i].Charge == 0 {
		return false
	}
	free := 0
	for _, c := range f.Cards {
		if c.FreeBytes >= f.Models[i].Charge {
			free++
		}
	}
	return free >= max(f.Models[i].TP, 1)
}

// defaultFleetTTL bounds how long GET /admin/fleet is reused when Fits is set and FleetTTL is 0.
const defaultFleetTTL = 2 * time.Second

func (c *Client) fleetTTL() time.Duration {
	if c.FleetTTL > 0 {
		return c.FleetTTL
	}
	if c.Fits != nil {
		return defaultFleetTTL
	}
	return 0
}

// InvalidateFleet drops any cached GET /admin/fleet snapshot so the next read sees fresh state.
func (c *Client) InvalidateFleet() {
	c.mu.Lock()
	c.fleetAt = time.Time{}
	c.fleetWrites++
	c.mu.Unlock()
}

func cloneFleet(f Fleet) Fleet {
	f.Models = slices.Clone(f.Models)
	f.Cards = slices.Clone(f.Cards)
	return f
}

// FleetLook is the longest background work waits between two looks at the fleet, so whoever gives up on it
// waits longer than this, or one unlucky look is all it gets.
const FleetLook = 30 * time.Second

// FleetLoad reads what every model in Radiance's fleet is doing, for every client, from
// /admin/fleet, which Studio's key reads as an operator. When a separate text server is configured,
// its fleet models are merged in (falling back to /v1/models when the text server does not expose
// /admin/fleet), while Cards stays the media server's accelerators.
func (c *Client) FleetLoad(ctx context.Context) (Fleet, error) {
	ttl := c.fleetTTL()
	if ttl <= 0 {
		return c.fetchFleet(ctx)
	}
	c.mu.Lock()
	writes := c.fleetWrites
	c.mu.Unlock()
	kept := func() (Fleet, bool) {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.fleetCache, c.fleetWrites == writes && !c.fleetAt.IsZero() && time.Since(c.fleetAt) < ttl
	}
	// Callers that find it out of date share one request for the next, each with its own copy.
	fleet, err := shared(ctx, c, fmt.Sprintf("fleet %d", writes), kept, func(ctx context.Context) (Fleet, error) {
		found, err := c.fetchFleet(ctx)
		if err != nil {
			return found, err
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.fleetWrites == writes {
			c.fleetCache, c.fleetAt = found, time.Now()
		}
		return found, nil
	})
	return cloneFleet(fleet), err
}

func (c *Client) fetchFleet(ctx context.Context) (Fleet, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var fleet Fleet
	err := c.json(ctx, "GET", "/admin/fleet", nil, &fleet)
	if err != nil {
		return fleet, err
	}
	if c.text != nil {
		seen := make(map[string]bool, len(fleet.Models))
		for _, m := range fleet.Models {
			seen[m.ID] = true
		}
		var textFleet Fleet
		if textErr := c.text.json(ctx, "GET", "/admin/fleet", nil, &textFleet); textErr == nil {
			for _, m := range textFleet.Models {
				if !seen[m.ID] {
					m.TextServer = true
					fleet.Models = append(fleet.Models, m)
					seen[m.ID] = true
				}
			}
		} else {
			var listed struct {
				Data []struct {
					ID string `json:"id"`
				} `json:"data"`
			}
			if listErr := c.text.json(ctx, http.MethodGet, "/v1/models", nil, &listed); listErr == nil {
				for _, m := range listed.Data {
					if m.ID != "" && !seen[m.ID] {
						fleet.Models = append(fleet.Models, FleetModel{ID: m.ID, State: "resident", TextServer: true})
						seen[m.ID] = true
					}
				}
			}
		}
	}
	c.logFailedLoads(fleet)
	return fleet, nil
}

// logFailedLoads logs why each model that failed to load did, once until it opens or fails otherwise,
// as Radiance tries a failed load again every 15 seconds while a request waits.
func (c *Client) logFailedLoads(fleet Fleet) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, m := range fleet.Models {
		why := m.ErrorCode + " " + m.Error
		switch {
		case m.Adapter:
		case m.State == "resident" || m.State == "parked":
			delete(c.failedLoads, m.ID)
		case m.State == "failed" && c.failedLoads[m.ID] != why:
			if c.failedLoads == nil {
				c.failedLoads = map[string]string{}
			}
			c.failedLoads[m.ID] = why
			slog.Warn("Radiance failed to load a model", "model", m.ID, "code", m.ErrorCode, "error", wording.Truncate(m.Error, 2000))
		}
	}
}

// Version reads the build Radiance runs from its fleet: a fleet's /version belongs to one model and
// is refused when none is named.
func (c *Client) Version(ctx context.Context) (string, error) {
	fleet, err := c.FleetLoad(ctx)
	return fleet.Version, err
}

// ModelStats are a resident text model's speeds now, in tokens a second.
type ModelStats struct {
	PrefillTPS float64 `json:"prefill_tps"`
	DecodeTPS  float64 `json:"decode_tps"`
}

func (c *Client) Stats(ctx context.Context, model string) (ModelStats, error) {
	var stats ModelStats
	if c.text != nil {
		if err := c.text.json(ctx, http.MethodGet, "/stats?model="+url.QueryEscape(model), nil, &stats); err == nil {
			return stats, nil
		}
	}
	err := c.json(ctx, http.MethodGet, "/stats?model="+url.QueryEscape(model), nil, &stats)
	return stats, err
}

// ModelAction asks Radiance's fleet to load, park, unload, pin or unpin a model. A load answers
// once Radiance has started it; /admin/fleet shows when it is resident.
func (c *Client) ModelAction(ctx context.Context, name, action string) error {
	target := c
	if c.text != nil {
		if fleet, err := c.text.FleetLoad(ctx); err == nil && slices.ContainsFunc(fleet.Models, func(m FleetModel) bool { return m.ID == name }) {
			target = c.text
		}
	}
	path := "/admin/models/" + url.PathEscape(name) + "/" + url.PathEscape(action)
	if action == "load" {
		path += "?wait=0"
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), 5*time.Minute)
	defer cancel()
	body, err := target.request(ctx, http.MethodPost, path, []byte("{}"))
	if err == nil {
		body.Close()
		c.InvalidateModels()
	}
	return err
}

// CheckFleet asks Radiance whether it would accept text as its fleet file, changing nothing.
func (c *Client) CheckFleet(ctx context.Context, text string) error {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), LoadWait)
	defer cancel()
	body, err := c.send(ctx, http.MethodPost, "/admin/reload/check", "application/yaml", []byte(text))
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
		c.InvalidateModels()
	}
	return err
}
