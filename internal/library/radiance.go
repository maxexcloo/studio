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
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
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
	// Stale says the file changed since Radiance last loaded it, so it needs a reload.
	Stale bool `json:"stale"`
}

// fleetChange is an edit to one fleet entry, its route's, at the file version the editor read.
type fleetChange struct {
	Entry   string `json:"-" path:"name"`
	Version string `json:"version"`
	agent.FleetModel
}

// fleetConfigChange replaces the full radiance.yaml text at the file version the editor read.
type fleetConfigChange struct {
	Version string `json:"version"`
	Text    string `json:"text"`
}

func administrator(a accounts.Account) error {
	if a.Role != accounts.Administrator {
		return plugin.Refuse(http.StatusForbidden, "Administrator access required")
	}
	return nil
}

type modelActionForm struct {
	Name   string `json:"-" path:"name"`
	Action string `json:"-" path:"action"`
}

// modelAction loads, parks, unloads, pins or unpins a model through Radiance's own admin API.
func (l library) modelAction(ctx context.Context, a accounts.Account, in modelActionForm) (plugin.None, error) {
	if err := administrator(a); err != nil {
		return plugin.None{}, err
	}
	if !slices.Contains([]string{"load", "park", "unload", "pin", "unpin"}, in.Action) {
		return plugin.None{}, plugin.Refuse(http.StatusNotFound, "Choose load, park, unload, pin or unpin")
	}
	if err := l.Radiance.ModelAction(ctx, in.Name, in.Action); err != nil {
		return plugin.None{}, plugin.UpstreamError(err)
	}
	l.fleetChanged(ctx)
	return plugin.None{}, nil
}

// reloadRadiance asks Radiance to re-read its fleet file; an invalid file is refused without
// changing the running fleet.
func (l library) reloadRadiance(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	if err := administrator(a); err != nil {
		return plugin.None{}, err
	}
	if err := l.reload(ctx); err != nil {
		return plugin.None{}, plugin.UpstreamError(err)
	}
	l.fleetChanged(ctx)
	return plugin.None{}, nil
}

// reload has Radiance re-read its fleet file and remembers the version it read.
func (l library) reload(ctx context.Context) error {
	var version string
	if l.Agent != nil {
		if f, err := l.Agent.Fleet(ctx); err != nil {
			slog.Warn("Studio could not read Radiance's fleet file before a reload", "error", err)
		} else {
			version = f.Version
		}
	}
	if err := l.Radiance.Reload(ctx); err != nil {
		return err
	}
	if version != "" {
		l.loaded.Store(version)
	}
	return nil
}

// reloadOrRestore has Radiance read the fleet file just written as version, putting the old text back
// if Radiance refuses it.
func (l library) reloadOrRestore(ctx context.Context, version string) error {
	if err := l.Radiance.Reload(ctx); err != nil {
		if restore := l.Agent.RestoreFleet(ctx, version); restore != nil {
			slog.Error("Studio could not restore Radiance's fleet file after a refused reload", "error", restore)
			err = errors.Join(err, restore)
		}
		return err
	}
	l.loaded.Store(version)
	return nil
}

// fleetConfig reads the full text of Radiance's fleet file (radiance.yaml) and its version.
func (l library) fleetConfig(ctx context.Context, a accounts.Account, _ plugin.None) (agent.FleetConfig, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.FleetConfig{}, err
	}
	cfg, err := l.Agent.FleetConfig(ctx)
	return cfg, plugin.DownloadError(err)
}

// saveFleetConfig validates a candidate radiance.yaml with studio-agent and Radiance before
// writing it atomically and hot-reloading Radiance, restoring the previous file if reload fails.
func (l library) saveFleetConfig(ctx context.Context, a accounts.Account, change fleetConfigChange) (agent.FleetConfig, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.FleetConfig{}, err
	}
	if err := l.Agent.CheckFleetConfig(ctx, change.Version, change.Text); err != nil {
		return agent.FleetConfig{}, plugin.DownloadError(err)
	}
	if err := l.Radiance.CheckFleet(ctx, change.Text); err != nil {
		return agent.FleetConfig{}, plugin.UpstreamError(err)
	}
	saved, err := l.Agent.SaveFleetConfig(ctx, change.Version, change.Text)
	if err != nil {
		return agent.FleetConfig{}, plugin.DownloadError(err)
	}
	// The request may end before Radiance answers; the file must not stay changed if it refuses.
	ctx = context.WithoutCancel(ctx)
	if err := l.reloadOrRestore(ctx, saved.Version); err != nil {
		return agent.FleetConfig{}, plugin.UpstreamError(err)
	}
	l.syncModels(ctx)
	l.fleetChanged(ctx)
	return saved, nil
}

// fleet lists the entries of Radiance's fleet file, each with its state in Radiance's fleet.
func (l library) fleet(ctx context.Context, a accounts.Account, _ plugin.None) (fleetFile, error) {
	if err := l.MayManageFiles(a); err != nil {
		return fleetFile{}, err
	}
	f, err := l.Agent.Fleet(ctx)
	if err != nil {
		return fleetFile{}, plugin.DownloadError(err)
	}
	l.pruneModels(ctx, f)
	return l.withStates(ctx, f), nil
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
	// The first version Studio sees is taken as the one Radiance started with.
	l.loaded.CompareAndSwap(nil, f.Version)
	out := fleetFile{Version: f.Version, Models: make([]fleetModel, 0, len(f.Models)), Stale: l.loaded.Load() != f.Version}
	for _, m := range f.Models {
		out.Models = append(out.Models, fleetModel{FleetModel: m, State: states[m.Name], Problem: problems[m.Name]})
	}
	return out
}

// setFleetModel adds or edits a fleet entry; removeFleetModel removes one. Each has Radiance check
// the new file first where it can, then writes it and reloads, putting the old text back if
// Radiance refuses it.
func (l library) setFleetModel(ctx context.Context, a accounts.Account, change fleetChange) (fleetFile, error) {
	if err := l.MayManageFiles(a); err != nil {
		return fleetFile{}, err
	}
	change.Name = change.Entry
	return l.changeFleet(ctx,
		func(ctx context.Context) (string, error) {
			return l.Agent.PreviewFleetModel(ctx, change.Version, change.FleetModel)
		},
		func(ctx context.Context) (agent.Fleet, error) {
			return l.Agent.SetFleetModel(ctx, change.Version, change.FleetModel)
		})
}

type fleetRemoval struct {
	Name    string `json:"-" path:"name"`
	Version string `json:"-" query:"version"`
}

func (l library) removeFleetModel(ctx context.Context, a accounts.Account, in fleetRemoval) (fleetFile, error) {
	if err := l.MayManageFiles(a); err != nil {
		return fleetFile{}, err
	}
	return l.changeFleet(ctx,
		func(ctx context.Context) (string, error) {
			return l.Agent.PreviewRemoveFleetModel(ctx, in.Version, in.Name)
		},
		func(ctx context.Context) (agent.Fleet, error) {
			return l.Agent.RemoveFleetModel(ctx, in.Version, in.Name)
		})
}

func (l library) changeFleet(ctx context.Context, preview func(context.Context) (string, error), apply func(context.Context) (agent.Fleet, error)) (fleetFile, error) {
	f, upstream, err := l.applyFleet(ctx, preview, apply)
	switch {
	case upstream:
		return fleetFile{}, plugin.UpstreamError(err)
	case err != nil:
		return fleetFile{}, plugin.DownloadError(err)
	}
	return l.withStates(ctx, f), nil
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
	if err := l.reloadOrRestore(ctx, f.Version); err != nil {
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
	l.GoTask(func() { l.Names.Tidy(tidyCtx) })
	for _, id := range l.Administrators(ctx) {
		fleetReloaded.Publish(l.Publish, id, struct{}{})
	}
}

// joinRadiance serves a model file that has just landed as a model of its own, named by its stem,
// unless a fleet entry already loads it or takes that name; a new model is Not Reviewed until an
// administrator marks it. It waits for a busy Radiance as a move does. Radiance decides what it can serve: a file it refuses, such as one that
// isn't a model, stays in Files for Add to Radiance….
func (l library) joinRadiance(ctx context.Context, name, file string) {
	id, joined := fleetModelID(name), false
	err := l.onceFree(func() (err error) {
		joined, err = l.addToFleet(ctx, id, name, file)
		return err
	})
	if err != nil {
		slog.Warn("Radiance did not take a new model file as a model", "file", name, "error", err)
	}
	if !joined {
		return
	}
	if _, err := records.Get(ctx, l.Store, 0, records.ModelKind, id); !errors.Is(err, sql.ErrNoRows) {
		return
	}
	var saved records.Entry
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
		saved, err = records.Save(ctx, tx, records.Entry{Kind: records.ModelKind, ID: id, Name: radiance.ModelName(id), Data: json.RawMessage("{}")}, 0)
		return err
	})
	if err != nil {
		slog.Warn("Studio could not record a new model", "model", id, "error", err)
		return
	}
	l.Changed(ctx, core.ItemSaved, saved)
}

// addToFleet gives a model file a fleet entry named id, reporting false where one already loads the
// file or takes the name.
func (l library) addToFleet(ctx context.Context, id, name, file string) (bool, error) {
	f, err := l.Agent.Fleet(ctx)
	if err != nil {
		return false, err
	}
	if referenced(f)[filepath.Clean(file)] != "" || slices.ContainsFunc(f.Models, func(m agent.FleetModel) bool {
		return m.Name == id || strings.HasSuffix(m.Model, "/"+path.Base(name))
	}) {
		return false, nil
	}
	target := agent.File{Directory: records.ModelKind, Name: name, Path: file}
	if listing, err := l.Agent.List(ctx); err == nil {
		if i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == records.ModelKind && f.Path == file }); i >= 0 {
			target = listing.Files[i]
		}
	}
	entry := l.suggestEntry(ctx, target, f).Entry
	entry.Name = id
	_, _, err = l.applyFleet(ctx,
		func(ctx context.Context) (string, error) { return l.Agent.PreviewFleetModel(ctx, f.Version, entry) },
		func(ctx context.Context) (agent.Fleet, error) { return l.Agent.SetFleetModel(ctx, f.Version, entry) })
	return err == nil, err
}
