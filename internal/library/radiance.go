package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strings"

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

// fleetConfigChange replaces the full radiance.yaml text at the file version the editor read.
type fleetConfigChange struct {
	Version string `json:"version"`
	Text    string `json:"text"`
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

// reloadRadiance asks Radiance to re-read its fleet file; an invalid file is refused without
// changing the running fleet.
func (l library) reloadRadiance(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !administrator(w, a) {
		return
	}
	if err := l.Radiance.Reload(r.Context()); err != nil {
		plugin.Upstream(w, err)
		return
	}
	l.fleetChanged(r.Context())
	w.WriteHeader(http.StatusNoContent)
}

// fleetConfig reads the full text of Radiance's fleet file (radiance.yaml) and its version.
func (l library) fleetConfig(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !l.Downloads(w, a) {
		return
	}
	cfg, err := l.Agent.FleetConfig(r.Context())
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, http.StatusOK, cfg)
}

// saveFleetConfig validates a candidate radiance.yaml with studio-agent and Radiance before
// writing it atomically and hot-reloading Radiance, restoring the previous file if reload fails.
func (l library) saveFleetConfig(w http.ResponseWriter, r *http.Request, a store.Account) {
	var change fleetConfigChange
	if !l.Downloads(w, a) || !plugin.DecodeLimit(w, r, &change, 1<<20) {
		return
	}
	ctx := r.Context()
	if err := l.Agent.CheckFleetConfig(ctx, change.Version, change.Text); err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	if err := l.Radiance.CheckFleet(ctx, change.Text); err != nil {
		plugin.Upstream(w, err)
		return
	}
	saved, err := l.Agent.SaveFleetConfig(ctx, change.Version, change.Text)
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	// The request may end before Radiance answers; the file must not stay changed if it refuses.
	ctx = context.WithoutCancel(ctx)
	if err := l.Radiance.Reload(ctx); err != nil {
		if restore := l.Agent.RestoreFleet(ctx, saved.Version); restore != nil {
			slog.Error("Studio could not restore Radiance's fleet file after a refused reload", "error", restore)
			err = errors.Join(err, restore)
		}
		plugin.Upstream(w, err)
		return
	}
	l.syncModels(ctx)
	l.fleetChanged(ctx)
	plugin.JSON(w, http.StatusOK, saved)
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
	f, upstream, err := l.applyFleet(r.Context(), preview, apply)
	switch {
	case upstream:
		plugin.Upstream(w, err)
	case err != nil:
		plugin.DownloadFailed(w, err)
	default:
		plugin.JSON(w, http.StatusOK, l.withStates(r.Context(), f))
	}
}

// applyFleet has Radiance check a fleet file change, writes it and reloads, putting the old text
// back if Radiance refuses it; upstream marks an error that is Radiance's rather than studio-agent's.
func (l library) applyFleet(ctx context.Context, preview func(context.Context) (string, error), apply func(context.Context) (agent.Fleet, error)) (agent.Fleet, bool, error) {
	text, err := preview(ctx)
	if err != nil {
		return agent.Fleet{}, false, err
	}
	if err := l.Radiance.CheckFleet(ctx, text); err != nil {
		return agent.Fleet{}, true, err
	}
	f, err := apply(ctx)
	if err != nil {
		return agent.Fleet{}, false, err
	}
	// The request may end before Radiance answers; the file must not stay changed if it refuses.
	ctx = context.WithoutCancel(ctx)
	if err := l.Radiance.Reload(ctx); err != nil {
		if restore := l.Agent.RestoreFleet(ctx, f.Version); restore != nil {
			slog.Error("Studio could not restore Radiance's fleet file after a refused reload", "error", restore)
			err = errors.Join(err, restore)
		}
		return agent.Fleet{}, true, err
	}
	l.pruneModels(ctx, f)
	l.fleetChanged(ctx)
	return f, false, nil
}

// fleetChanged tells administrators Radiance's models or fleet file changed.
func (l library) fleetChanged(ctx context.Context) {
	tidyCtx := l.Context
	if tidyCtx == nil {
		tidyCtx = context.WithoutCancel(ctx)
	}
	l.goTask(func() { l.tidy(tidyCtx) })
	for _, id := range l.administrators(ctx) {
		l.Publish(id, "fleet.changed", struct{}{})
	}
}

// joinRadiance serves a model file that has just landed as a model of its own, named by its stem,
// unless a fleet entry already loads it or takes that name; a new model is Not Reviewed until an
// administrator marks it. Radiance decides what it can serve: a file it refuses, such as one that
// isn't a model, stays in Files for Add to Radiance….
func (l library) joinRadiance(ctx context.Context, name, file string) {
	f, err := l.Agent.Fleet(ctx)
	if err != nil {
		slog.Warn("Studio could not read Radiance's fleet file to add a model", "file", name, "error", err)
		return
	}
	id := strings.TrimSuffix(path.Base(name), path.Ext(name))
	if referenced(f)[filepath.Clean(file)] != "" || slices.ContainsFunc(f.Models, func(m agent.FleetModel) bool {
		return m.Name == id || strings.HasSuffix(m.Model, "/"+path.Base(name))
	}) {
		return
	}
	target := agent.File{Directory: modelKind, Name: name, Path: file}
	if listing, err := l.Agent.List(ctx); err == nil {
		if i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == modelKind && f.Path == file }); i >= 0 {
			target = listing.Files[i]
		}
	}
	live, _ := l.Radiance.FleetLoad(ctx)
	var info *agent.ModelSizing
	if sizing, err := l.Agent.Sizing(ctx, modelKind, target.Name); err == nil && sizing.WeightBytes > 0 {
		info = &sizing
	}
	entry := suggestFleetEntry(target, info, f, live).Entry
	entry.Name = id
	_, _, err = l.applyFleet(ctx,
		func(ctx context.Context) (string, error) { return l.Agent.PreviewFleetModel(ctx, f.Version, entry) },
		func(ctx context.Context) (agent.Fleet, error) { return l.Agent.SetFleetModel(ctx, f.Version, entry) })
	if err != nil {
		slog.Warn("Radiance did not take a new model file as a model", "file", name, "error", err)
		return
	}
	if _, err := get(ctx, l.Store, 0, modelKind, id); !errors.Is(err, sql.ErrNoRows) {
		return
	}
	var saved Entry
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
		saved, err = save(ctx, tx, Entry{Kind: modelKind, ID: id, Name: radiance.ModelName(id), Data: json.RawMessage("{}")}, 0)
		return err
	})
	if err != nil {
		slog.Warn("Studio could not record a new model", "model", id, "error", err)
		return
	}
	l.changed(ctx, "item.saved", saved)
}
