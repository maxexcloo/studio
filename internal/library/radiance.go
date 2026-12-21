package library

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// fleetModel is an entry of Radiance's fleet file with the state Radiance's fleet reports for it.
type fleetModel struct {
	agent.FleetModel
	State string `json:"state,omitempty"`
	// Problem is why a failed model failed, from Radiance's error code.
	Problem string `json:"problem,omitempty"`
}

type fleetFile struct {
	Version string       `json:"version"`
	Models  []fleetModel `json:"models"`
}

// fleetChange is an edit to one fleet entry at the file version the editor read.
type fleetChange struct {
	Version string `json:"version"`
	agent.FleetModel
}

func administrator(w http.ResponseWriter, a store.Account) bool {
	if a.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return false
	}
	return true
}

// modelAction loads, parks, unloads, pins or unpins a model through Radiance's own admin API.
func (l library) modelAction(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !administrator(w, a) {
		return
	}
	action := r.PathValue("action")
	if !slices.Contains([]string{"load", "park", "unload", "pin", "unpin"}, action) {
		plugin.Problem(w, http.StatusNotFound, "Choose load, park, unload, pin or unpin")
		return
	}
	if err := l.Radiance.ModelAction(r.Context(), r.PathValue("name"), action); err != nil {
		plugin.Upstream(w, err)
		return
	}
	l.fleetChanged(r.Context())
	w.WriteHeader(http.StatusNoContent)
}

// fleet lists the entries of Radiance's fleet file, each with its state in Radiance's fleet.
func (l library) fleet(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !l.Downloads(w, a) {
		return
	}
	f, err := l.Agent.Fleet(r.Context())
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	l.pruneModels(r.Context(), f)
	plugin.JSON(w, http.StatusOK, l.withStates(r.Context(), f))
}

func (l library) withStates(ctx context.Context, f agent.Fleet) fleetFile {
	states, problems := map[string]string{}, map[string]string{}
	if live, err := l.Radiance.FleetLoad(ctx); err != nil {
		slog.Warn("Studio could not read Radiance's fleet", "error", err)
	} else {
		for _, m := range live.Models {
			states[m.ID], problems[m.ID] = m.State, radiance.LoadFailure(m.ErrorCode)
		}
	}
	out := fleetFile{Version: f.Version, Models: make([]fleetModel, 0, len(f.Models))}
	for _, m := range f.Models {
		out.Models = append(out.Models, fleetModel{FleetModel: m, State: states[m.Name], Problem: problems[m.Name]})
	}
	return out
}

// setFleetModel adds or edits a fleet entry; removeFleetModel removes one. Each has Radiance check
// the new file first where it can, then writes it and reloads, putting the old text back if
// Radiance refuses it.
func (l library) setFleetModel(w http.ResponseWriter, r *http.Request, a store.Account) {
	var change fleetChange
	if !l.Downloads(w, a) || !plugin.Decode(w, r, &change) {
		return
	}
	change.Name = r.PathValue("name")
	l.changeFleet(w, r,
		func(ctx context.Context) (string, error) {
			return l.Agent.PreviewFleetModel(ctx, change.Version, change.FleetModel)
		},
		func(ctx context.Context) (agent.Fleet, error) {
			return l.Agent.SetFleetModel(ctx, change.Version, change.FleetModel)
		})
}

func (l library) removeFleetModel(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !l.Downloads(w, a) {
		return
	}
	version, name := r.URL.Query().Get("version"), r.PathValue("name")
	l.changeFleet(w, r,
		func(ctx context.Context) (string, error) { return l.Agent.PreviewRemoveFleetModel(ctx, version, name) },
		func(ctx context.Context) (agent.Fleet, error) { return l.Agent.RemoveFleetModel(ctx, version, name) })
}

func (l library) changeFleet(w http.ResponseWriter, r *http.Request, preview func(context.Context) (string, error), apply func(context.Context) (agent.Fleet, error)) {
	ctx := r.Context()
	text, err := preview(ctx)
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	if err := l.Radiance.CheckFleet(ctx, text); err != nil {
		plugin.Upstream(w, err)
		return
	}
	f, err := apply(ctx)
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	// The request may end before Radiance answers; the file must not stay changed if it refuses.
	ctx = context.WithoutCancel(ctx)
	if err := l.Radiance.Reload(ctx); err != nil {
		if restore := l.Agent.RestoreFleet(ctx, f.Version); restore != nil {
			slog.Error("Studio could not restore Radiance's fleet file after a refused reload", "error", restore)
			err = errors.Join(err, restore)
		}
		plugin.Upstream(w, err)
		return
	}
	l.pruneModels(ctx, f)
	l.fleetChanged(ctx)
	plugin.JSON(w, http.StatusOK, l.withStates(ctx, f))
}

// fleetChanged tells administrators Radiance's models or fleet file changed.
func (l library) fleetChanged(ctx context.Context) {
	go l.tidy(context.WithoutCancel(ctx))
	for _, id := range l.administrators(ctx) {
		l.Publish(id, "fleet.changed", struct{}{})
	}
}
