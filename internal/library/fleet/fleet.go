// Package fleet is Radiance's fleet file, which says what it can load, and the models in it: reading and editing
// it, which studio-agent does and Radiance checks, working out the entry a model file needs, and loading and
// unloading models. It keeps Library's records of models in line with it.
package fleet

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
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Service reads and changes the fleet.
type Service struct {
	*core.Service
	loras *loras.Service
	// loaded is the version of the fleet file Radiance runs with, as far as Studio knows.
	loaded atomic.Value
}

func New(c *core.Service, l *loras.Service) *Service { return &Service{Service: c, loras: l} }

var fleetReloaded = events.Of[struct{}]("library.fleet.changed")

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

// FleetChange is an edit to one fleet entry, its route's, at the file version the editor read.
type FleetChange struct {
	Entry   string `json:"-" path:"name"`
	Version string `json:"version"`
	agent.FleetModel
}

// FleetConfigChange replaces the full radiance.yaml text at the file version the editor read.
type FleetConfigChange struct {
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

// ModelAction loads, parks, unloads, pins or unpins a model through Radiance's own admin API.
func (s *Service) ModelAction(ctx context.Context, a accounts.Account, in modelActionForm) (plugin.None, error) {
	if err := administrator(a); err != nil {
		return plugin.None{}, err
	}
	if !slices.Contains([]string{"load", "park", "unload", "pin", "unpin"}, in.Action) {
		return plugin.None{}, plugin.Refuse(http.StatusNotFound, "Choose load, park, unload, pin or unpin")
	}
	if err := s.Radiance.ModelAction(ctx, in.Name, in.Action); err != nil {
		return plugin.None{}, plugin.UpstreamError(err)
	}
	s.FleetChanged(ctx)
	return plugin.None{}, nil
}

// ReloadRadiance asks Radiance to re-read its fleet file; an invalid file is refused without
// changing the running fleet.
func (s *Service) ReloadRadiance(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	if err := administrator(a); err != nil {
		return plugin.None{}, err
	}
	if err := s.Reload(ctx); err != nil {
		return plugin.None{}, plugin.UpstreamError(err)
	}
	s.FleetChanged(ctx)
	return plugin.None{}, nil
}

// Reload has Radiance re-read its fleet file and remembers the version it read.
func (s *Service) Reload(ctx context.Context) error {
	var version string
	if s.Agent != nil {
		if f, err := s.Agent.Fleet(ctx); err != nil {
			slog.Warn("Studio could not read Radiance's fleet file before a reload", "error", err)
		} else {
			version = f.Version
		}
	}
	if err := s.Radiance.Reload(ctx); err != nil {
		return err
	}
	if version != "" {
		s.loaded.Store(version)
	}
	return nil
}

// reloadOrRestore has Radiance read the fleet file just written as version, putting the old text back
// if Radiance refuses it.
func (s *Service) reloadOrRestore(ctx context.Context, version string) error {
	if err := s.Radiance.Reload(ctx); err != nil {
		if restore := s.Agent.RestoreFleet(ctx, version); restore != nil {
			slog.Error("Studio could not restore Radiance's fleet file after a refused reload", "error", restore)
			err = errors.Join(err, restore)
		}
		return err
	}
	s.loaded.Store(version)
	return nil
}

// Config reads the full text of Radiance's fleet file (radiance.yaml) and its version.
func (s *Service) Config(ctx context.Context, a accounts.Account, _ plugin.None) (agent.FleetConfig, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.FleetConfig{}, err
	}
	cfg, err := s.Agent.FleetConfig(ctx)
	return cfg, plugin.DownloadError(err)
}

// SaveConfig validates a candidate radiance.yaml with studio-agent and Radiance before
// writing it atomically and hot-reloading Radiance, restoring the previous file if reload fails.
func (s *Service) SaveConfig(ctx context.Context, a accounts.Account, change FleetConfigChange) (agent.FleetConfig, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.FleetConfig{}, err
	}
	if err := s.Agent.CheckFleetConfig(ctx, change.Version, change.Text); err != nil {
		return agent.FleetConfig{}, plugin.DownloadError(err)
	}
	if err := s.Radiance.CheckFleet(ctx, change.Text); err != nil {
		return agent.FleetConfig{}, plugin.UpstreamError(err)
	}
	saved, err := s.Agent.SaveFleetConfig(ctx, change.Version, change.Text)
	if err != nil {
		return agent.FleetConfig{}, plugin.DownloadError(err)
	}
	// The request may end before Radiance answers; the file must not stay changed if it refuses.
	ctx = context.WithoutCancel(ctx)
	if err := s.reloadOrRestore(ctx, saved.Version); err != nil {
		return agent.FleetConfig{}, plugin.UpstreamError(err)
	}
	s.Sync(ctx)
	s.FleetChanged(ctx)
	return saved, nil
}

// List lists the entries of Radiance's fleet file, each with its state in Radiance's fleet.
func (s *Service) List(ctx context.Context, a accounts.Account, _ plugin.None) (fleetFile, error) {
	if err := s.MayManageFiles(a); err != nil {
		return fleetFile{}, err
	}
	f, err := s.Agent.Fleet(ctx)
	if err != nil {
		return fleetFile{}, plugin.DownloadError(err)
	}
	s.pruneModels(ctx, f)
	return s.withStates(ctx, f), nil
}

func (s *Service) withStates(ctx context.Context, f agent.Fleet) fleetFile {
	states, problems := map[string]string{}, map[string]string{}
	if live, err := s.Radiance.FleetLoad(ctx); err != nil {
		slog.Warn("Studio could not read Radiance's fleet", "error", err)
	} else {
		for _, m := range live.Models {
			states[m.ID], problems[m.ID] = m.State, radiance.LoadFailure(m.ErrorCode)
		}
	}
	// The first version Studio sees is taken as the one Radiance started with.
	s.loaded.CompareAndSwap(nil, f.Version)
	out := fleetFile{Version: f.Version, Models: make([]fleetModel, 0, len(f.Models)), Stale: s.loaded.Load() != f.Version}
	for _, m := range f.Models {
		out.Models = append(out.Models, fleetModel{FleetModel: m, State: states[m.Name], Problem: problems[m.Name]})
	}
	return out
}

// SetModel adds or edits a fleet entry; RemoveModel removes one. Each has Radiance check
// the new file first where it can, then writes it and reloads, putting the old text back if
// Radiance refuses it.
func (s *Service) SetModel(ctx context.Context, a accounts.Account, change FleetChange) (fleetFile, error) {
	if err := s.MayManageFiles(a); err != nil {
		return fleetFile{}, err
	}
	change.Name = change.Entry
	return s.changeFleet(ctx,
		func(ctx context.Context) (string, error) {
			return s.Agent.PreviewFleetModel(ctx, change.Version, change.FleetModel)
		},
		func(ctx context.Context) (agent.Fleet, error) {
			return s.Agent.SetFleetModel(ctx, change.Version, change.FleetModel)
		})
}

// FleetRemoval names the entry to remove and the file's version last read.
type FleetRemoval struct {
	Name    string `json:"-" path:"name"`
	Version string `json:"-" query:"version"`
}

// RemoveModel removes a fleet entry, as SetModel sets one.
func (s *Service) RemoveModel(ctx context.Context, a accounts.Account, in FleetRemoval) (fleetFile, error) {
	if err := s.MayManageFiles(a); err != nil {
		return fleetFile{}, err
	}
	return s.changeFleet(ctx,
		func(ctx context.Context) (string, error) {
			return s.Agent.PreviewRemoveFleetModel(ctx, in.Version, in.Name)
		},
		func(ctx context.Context) (agent.Fleet, error) {
			return s.Agent.RemoveFleetModel(ctx, in.Version, in.Name)
		})
}

func (s *Service) changeFleet(ctx context.Context, preview func(context.Context) (string, error), apply func(context.Context) (agent.Fleet, error)) (fleetFile, error) {
	f, upstream, err := s.Apply(ctx, preview, apply)
	switch {
	case upstream:
		return fleetFile{}, plugin.UpstreamError(err)
	case err != nil:
		return fleetFile{}, plugin.DownloadError(err)
	}
	return s.withStates(ctx, f), nil
}

// Apply has Radiance check a fleet file change, writes it and reloads, putting the old text
// back if Radiance refuses it; upstream marks an error that is Radiance's rather than studio-agent's.
func (s *Service) Apply(ctx context.Context, preview func(context.Context) (string, error), apply func(context.Context) (agent.Fleet, error)) (agent.Fleet, bool, error) {
	text, err := preview(ctx)
	if err != nil {
		return agent.Fleet{}, false, err
	}
	if err := s.Radiance.CheckFleet(ctx, text); err != nil {
		return agent.Fleet{}, true, err
	}
	f, err := apply(ctx)
	if err != nil {
		return agent.Fleet{}, false, err
	}
	// The request may end before Radiance answers; the file must not stay changed if it refuses.
	ctx = context.WithoutCancel(ctx)
	if err := s.reloadOrRestore(ctx, f.Version); err != nil {
		return agent.Fleet{}, true, err
	}
	s.pruneModels(ctx, f)
	s.FleetChanged(ctx)
	return f, false, nil
}

// FleetChanged tells administrators Radiance's models or fleet file changed.
func (s *Service) FleetChanged(ctx context.Context) {
	tidyCtx := s.Context
	if tidyCtx == nil {
		tidyCtx = context.WithoutCancel(ctx)
	}
	s.GoTask(func() { s.References.Tidy(tidyCtx) })
	for _, id := range s.Administrators(ctx) {
		fleetReloaded.Publish(s.Publish, id, struct{}{})
	}
}

// Join serves a model file that has just landed as a model of its own, named by its stem,
// unless a fleet entry already loads it or takes that name; a new model is Not Reviewed until an
// administrator marks it. It waits for a busy Radiance as a move does. Radiance decides what it can serve: a file it refuses, such as one that
// isn't a model, stays in Files for Add to Radiance….
func (s *Service) Join(ctx context.Context, name, file string) {
	id, joined := ModelID(name), false
	err := s.OnceFree(func() (err error) {
		joined, err = s.addToFleet(ctx, id, name, file)
		return err
	})
	if err != nil {
		slog.Warn("Radiance did not take a new model file as a model", "file", name, "error", err)
	}
	if !joined {
		return
	}
	if _, err := records.Get(ctx, s.Store, 0, records.ModelKind, id); !errors.Is(err, sql.ErrNoRows) {
		return
	}
	var saved records.Entry
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		saved, err = records.Save(ctx, tx, records.Entry{Kind: records.ModelKind, ID: id, Name: modelnames.FromID(id), Data: json.RawMessage("{}")}, 0)
		return err
	})
	if err != nil {
		slog.Warn("Studio could not record a new model", "model", id, "error", err)
		return
	}
	s.Changed(ctx, core.ItemSaved, saved)
}

// addToFleet gives a model file a fleet entry named id, reporting false where one already loads the
// file or takes the name.
func (s *Service) addToFleet(ctx context.Context, id, name, file string) (bool, error) {
	f, err := s.Agent.Fleet(ctx)
	if err != nil {
		return false, err
	}
	if Referenced(f)[filepath.Clean(file)] != "" || slices.ContainsFunc(f.Models, func(m agent.FleetModel) bool {
		return m.Name == id || strings.HasSuffix(m.Model, "/"+path.Base(name))
	}) {
		return false, nil
	}
	target := agent.File{Directory: records.ModelKind, Name: name, Path: file}
	if listing, err := s.Agent.List(ctx); err == nil {
		if i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == records.ModelKind && f.Path == file }); i >= 0 {
			target = listing.Files[i]
		}
	}
	entry := s.suggestEntry(ctx, target, f).Entry
	entry.Name = id
	_, _, err = s.Apply(ctx,
		func(ctx context.Context) (string, error) { return s.Agent.PreviewFleetModel(ctx, f.Version, entry) },
		func(ctx context.Context) (agent.Fleet, error) { return s.Agent.SetFleetModel(ctx, f.Version, entry) })
	return err == nil, err
}
