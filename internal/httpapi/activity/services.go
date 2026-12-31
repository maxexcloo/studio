package activity

import (
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type serviceDiagnostic struct {
	ID     string `json:"id"`
	State  string `json:"state"`
	Models int    `json:"models"`
	// Resident counts the models Radiance has loaded; Parked those it keeps in the machine's memory,
	// ready to return; Failed those that could not load; Loading those it is loading now.
	Resident int `json:"resident"`
	Parked   int `json:"parked"`
	Failed   int `json:"failed"`
	Loading  int `json:"loading"`
	Queued   int `json:"queued"`
	Running  int `json:"running"`
	// Paused is an administrator's pause on the service: Studio sends it nothing new.
	Paused bool `json:"paused,omitempty"`
}

// Services fills the Status button: what Radiance serves by kind, the account's work on each
// and, with the Cloud plugin, its daily usage.
func (a API) Services(ctx context.Context, account accounts.Account, _ plugin.None) ([]serviceDiagnostic, error) {
	load, err := a.DB.Jobs.QueueLoad(ctx, account.ID)
	if err != nil {
		return nil, err
	}
	models, err := a.Radiance.Catalogue(ctx, a.DB.Models, account)
	rows := []serviceDiagnostic{{ID: "images"}, {ID: "videos"}, {ID: "text"}, {ID: "cloud", State: "disabled"}}
	for _, model := range models {
		// A pool counts once, as lists offer it.
		if model.Member {
			continue
		}
		for i, serves := range []bool{model.Capabilities.Image, model.Capabilities.Video, model.Capabilities.Chat} {
			if !serves {
				continue
			}
			rows[i].Models++
			switch model.State {
			case "resident":
				rows[i].Resident++
			case "parked":
				rows[i].Parked++
			case "failed":
				rows[i].Failed++
			case "loading":
				rows[i].Loading++
			}
		}
	}
	for i := range 3 {
		switch {
		case err != nil:
			rows[i].State = "offline"
		case rows[i].Models == 0:
			rows[i].State = "unavailable"
		case rows[i].Failed == rows[i].Models:
			rows[i].State = "failed"
		default:
			rows[i].State = "ready"
		}
	}
	rowOf := map[string]int{"image": 0, "video": 1, "cloud.image": 3, "cloud.video": 3}
	for kind, l := range load {
		if row, ok := rowOf[kind]; ok {
			rows[row].Queued += l.Queued
			rows[row].Running += l.Running
		}
	}
	holds, err := a.DB.Jobs.ServiceHolds(ctx)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		rows[i].Paused = slices.Contains(holds, serviceKinds[rows[i].ID])
	}
	if a.Cloud && account.Access.Features["cloudModels"] {
		rows[3].State = "configured"
	}
	return rows, nil
}
