// Package fleet reads what Radiance says of the models and graphics cards it runs: which it has
// loaded, why it holds a request it hasn't started, and how long Studio waits for that.
package fleet

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/models"
)

// HoldReason asks Radiance why it holds a request for model it hasn't started: the model, or a
// member of its pool while none is resident, loading, being restored, waiting for room or failed to load; empty
// while it only waits its turn. failure is what the run fails with if the load keeps failing,
// empty unless Radiance's last try to load the model failed. One that found no memory waits for it
// only while other models hold some (crowded): on idle cards it would only fail again.
func HoldReason(client *radiance.Client, db *models.Store, model string) func(context.Context) (why, failure string) {
	return func(ctx context.Context) (string, string) {
		fleet, err := client.FleetLoad(ctx)
		if err != nil {
			return "", ""
		}
		cards, _ := Cards(ctx, client)
		rows := Rows(fleet, cards, model)
		if slices.ContainsFunc(rows, Resident) {
			return "", ""
		}
		// A pool's failed member says nothing while another loads.
		if i := slices.IndexFunc(rows, func(m radiance.FleetModel) bool { return m.State == "loading" || m.State == "waiting" }); i > 0 {
			rows = rows[i:]
		}
		for _, m := range rows {
			switch m.State {
			case "loading":
				return loadLine(radiance.NameOfCard(ctx, db, m.ID, cards[m.ID]), m), ""
			case "waiting":
				if m.WaitingFor == "host memory" {
					return WaitingForMemory, ""
				}
				return WaitingForCard, ""
			case "failed":
				// Radiance's fleet fails a model it can't fit beside other models' memory as unsupported.
				if m.ErrorCode == "unsupported" && hostCrowded(fleet, cards, m) {
					return WaitingForMemory, radiance.LoadRefusal
				}
				failure := cmp.Or(radiance.LoadFailure(m.ErrorCode), loadFailed)
				if m.ErrorCode == "insufficient_memory" {
					if crowded(fleet, cards, m) {
						return WaitingForCard, failure
					}
					failure = loadFailed
				}
				return failure, failure
			}
		}
		return "", ""
	}
}

// beside are the other models of m's server, without adapters and pools, which repeat a model's row.
func beside(fleet radiance.Fleet, cards map[string]radiance.Model, m radiance.FleetModel) []radiance.FleetModel {
	return slices.DeleteFunc(slices.Clone(fleet.Models), func(o radiance.FleetModel) bool {
		return o.Adapter || o.ID == m.ID || o.TextServer != m.TextServer || cards[o.ID].Virtual
	})
}

// crowded reports whether other models leave m fewer free cards than it spans, so its load may find
// memory once they go. A parked model is in the machine's memory and keeps no card. A model open on
// cards Radiance doesn't name may hold any of them.
func crowded(fleet radiance.Fleet, cards map[string]radiance.Model, m radiance.FleetModel) bool {
	held := map[string]bool{}
	for _, o := range beside(fleet, cards, m) {
		if o.State == "parked" {
			continue
		}
		if o.VRAMByCard == nil && (Resident(o) || o.State == "loading") {
			return true
		}
		for card, bytes := range o.VRAMByCard {
			if bytes > 0 {
				held[card] = true
			}
		}
	}
	if m.TP == 0 || len(fleet.Cards) == 0 || m.TextServer {
		return len(held) > 0
	}
	free := 0
	for _, c := range fleet.Cards {
		if !held[strconv.Itoa(c.Card)] {
			free++
		}
	}
	return free < m.TP
}

// hostCrowded reports whether other models hold any of the machine's memory.
func hostCrowded(fleet radiance.Fleet, cards map[string]radiance.Model, m radiance.FleetModel) bool {
	return slices.ContainsFunc(beside(fleet, cards, m), func(o radiance.FleetModel) bool {
		return slices.Contains([]string{"resident", "loading", "parked", "closing"}, o.State) || o.VRAM() > 0
	})
}

// loadLine says Radiance is loading model m, named name, or restoring it from where it was parked:
// how far that has got, else how long its last one took.
func loadLine(name string, m radiance.FleetModel) string {
	line, last := "Loading "+name, m.LoadSeconds
	if m.Doing == "restoring" {
		line, last = "Restoring "+name, m.RestoreSeconds
	}
	if detail := loadDetail(m.LoadProgress); detail != "" {
		return line + detail
	}
	switch seconds := math.Round(last); {
	case last <= 0:
		return line
	case seconds < 60:
		return fmt.Sprintf("%s · Usually %.0f s", line, max(1, seconds))
	}
	return fmt.Sprintf("%s · Usually %.0f min", line, math.Round(last/60))
}

// FollowLoad gives show what reason says holds a request, empty for nothing, at once and every
// LoadPoll until ctx ends.
func FollowLoad(ctx context.Context, reason func(context.Context) (why, failure string), show func(why string)) {
	ticker := time.NewTicker(LoadPoll)
	defer ticker.Stop()
	for {
		why, _ := reason(ctx)
		if ctx.Err() != nil {
			return
		}
		show(why)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// loadDetail is how far a model's load has got, as Radiance reports it: the share of its weights
// read, or the phase before or after the read.
func loadDetail(p *radiance.LoadProgress) string {
	switch {
	case p == nil:
		return ""
	case p.Phase == "reading" && p.TotalBytes > 0:
		return fmt.Sprintf(" · %d%% Read", min(99, p.ReadBytes*100/p.TotalBytes))
	case p.Phase == "preparing":
		return " · Preparing"
	case p.Phase == "starting":
		return " · Starting"
	}
	return ""
}
