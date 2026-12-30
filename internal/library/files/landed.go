package files

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/details"
	"github.com/maxexcloo/studio/internal/library/fleet"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
)

// everRecorded reports whether what a download brought has had a Library record, even one since
// deleted: a model or LoRA a person removed doesn't come back when Studio starts.
func (s *Service) everRecorded(ctx context.Context, d agent.Download) bool {
	id := strings.TrimSuffix(d.Name, ".safetensors")
	if d.Directory == records.ModelKind {
		id = fleet.ModelID(d.Name)
	}
	var recorded bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM library_item_versions WHERE owner_id=0 AND kind=? AND id=?)", d.Directory, id).Scan(&recorded)
	})
	if err != nil {
		slog.Warn("Studio could not look for a finished download's Library record", "file", d.Name, "error", err)
	}
	return recorded || err != nil
}

// recordNewLora saves a record for a LoRA file that arrived without one, so a run can name it at
// once, then fills it in from its metadata and header, which can wait a long time for the text model.
func (s *Service) recordNewLora(ctx context.Context, file string) {
	listing, err := s.Agent.List(ctx)
	if err != nil {
		slog.Warn("Studio could not read a new LoRA's metadata", "file", file, "error", err)
	}
	if saved, ok := s.recordLora(ctx, listing, file); ok {
		s.completeLora(ctx, saved)
	}
}

// recordLoras gives each LoRA file put beside Radiance by hand the record one brought in through
// Studio gets: Not Reviewed, and uncensored where its source says so. All are recorded before any
// is filled in, as that can wait for the text model. Files looks after its own downloads, and one
// that has had a record before stays without.
func (s *Service) recordLoras(ctx context.Context) error {
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return err
	}
	var recorded []records.Entry
	for _, f := range listing.Files {
		if f.Directory != "loras" || !strings.HasSuffix(f.Name, ".safetensors") || s.everRecorded(ctx, agent.Download{Directory: f.Directory, Name: f.Name}) ||
			slices.ContainsFunc(listing.Downloads, func(d agent.Download) bool { return d.Directory == f.Directory && d.Name == f.Name }) {
			continue
		}
		if saved, ok := s.recordLora(ctx, listing, f.Name); ok {
			recorded = append(recorded, saved)
		}
	}
	for _, saved := range recorded {
		s.completeLora(ctx, saved)
	}
	return nil
}

// FollowLoras records the LoRA files put beside Radiance by hand, when Studio starts and hourly.
func (s *Service) FollowLoras(ctx context.Context) {
	for {
		wait := time.Hour
		if err := s.recordLoras(ctx); err != nil {
			slog.Warn("Studio could not list the installed LoRAs to record new ones", "error", err)
			wait = time.Minute
		}
		if !s.Pause(wait) {
			return
		}
	}
}

// recordLora saves a bare record for a LoRA file, unless it has one.
func (s *Service) recordLora(ctx context.Context, listing agent.Listing, file string) (records.Entry, bool) {
	id := strings.TrimSuffix(file, ".safetensors")
	if _, err := records.Get(ctx, s.Store, 0, "loras", id); !errors.Is(err, sql.ErrNoRows) {
		return records.Entry{}, false
	}
	saved, err := s.keepLora(ctx, details.Bare(listing, id))
	if err != nil {
		slog.Warn("Studio could not record a new LoRA", "file", file, "error", err)
	}
	return saved, err == nil
}

// completeLora fills in a new LoRA's bare record.
func (s *Service) completeLora(ctx context.Context, saved records.Entry) {
	file := saved.ID
	filled, err := s.details.FillRecord(radiance.WithBackground(ctx), saved, false)
	if err == nil {
		// What was found is kept where Studio stopped the text model.
		saved, err = s.keepLora(context.WithoutCancel(ctx), filled.Entry)
	}
	// Someone's own change to the record meanwhile stays as they made it.
	if errors.Is(err, records.ErrConflict) {
		return
	}
	if err != nil {
		slog.Warn("Studio could not fill in a new LoRA's record", "file", file, "error", err)
		return
	}
	s.ApplyBase(ctx, saved)
}

// keepLora saves a LoRA's record as Studio's own and tells everyone who sees it.
func (s *Service) keepLora(ctx context.Context, e records.Entry) (records.Entry, error) {
	var saved records.Entry
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		saved, err = records.Save(ctx, tx, e, 0)
		return err
	})
	if err == nil {
		s.Changed(ctx, core.ItemSaved, saved)
	}
	return saved, err
}

// ApplyBase writes an installed LoRA record's base model into its file's metadata, where Radiance
// reads which models take it.
func (s *Service) ApplyBase(ctx context.Context, e records.Entry) {
	var data struct{ Base string }
	if e.Kind != "loras" || e.Owner != 0 || s.Agent == nil || json.Unmarshal(e.Data, &data) != nil || data.Base == "" {
		return
	}
	_, err := s.Agent.PatchLoRAMetadata(ctx, e.ID+".safetensors", map[string]any{"base_model": data.Base})
	if missing, ok := errors.AsType[*agent.Error](err); err != nil && (!ok || missing.Status != http.StatusNotFound) {
		slog.Warn("Studio could not write a LoRA's base model to its metadata", "lora", e.ID, "error", err)
	}
}
