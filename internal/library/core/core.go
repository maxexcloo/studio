// Package core is what several of Library's parts work with and none of them owns: Studio's services, work
// that outlives the request that asked for it, who is told, and saying a record changed.
//
// What one part alone needs stays in that part, however general it looks, and so does anything that reads or
// writes records, files or the fleet, asks Radiance or words an answer. Something belongs here only once two
// parts that can't import one another need the same thing.
package core

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/references"
	"github.com/maxexcloo/studio/internal/plugin"
)

// Service is what Library's parts share.
type Service struct {
	plugin.Services
	// References has what stored data names follow each change.
	References *references.Service
	mu         sync.Mutex
	stopping   bool
	wg         sync.WaitGroup
}

func New(services plugin.Services) *Service {
	return &Service{Services: services, References: references.New(services.Store, services.Radiance, services.References)}
}

// GoTask starts work that outlives the request that asked for it, unless Studio is stopping.
func (s *Service) GoTask(fn func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.stopping {
		s.wg.Go(fn)
	}
}

// Shutdown starts no more such work once Studio stops, and waits for what is under way.
func (s *Service) Shutdown(ctx context.Context) {
	<-ctx.Done()
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.wg.Wait()
}

// Pause waits, reporting false once Studio stops.
func (s *Service) Pause(wait time.Duration) bool {
	select {
	case <-time.After(wait):
		return true
	case <-s.Context.Done():
		return false
	}
}

// Administrators are the accounts told of files, downloads and the fleet.
func (s *Service) Administrators(ctx context.Context) []int64 {
	ids, err := s.Store.Accounts.AccessRecipients(ctx, 0, "")
	if err != nil {
		slog.Error("find download event recipients", "error", err)
	}
	return ids
}

// itemChange is what an event says of a record.
type itemChange struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Version int64  `json:"version"`
}

var (
	ItemDeleted = events.Of[itemChange]("library.item.deleted")
	ItemSaved   = events.Of[itemChange]("library.item.saved")
)

// Changed tells everyone who sees a record that it was saved or deleted, and has what stored data names
// follow a model or LoRA everyone shares.
func (s *Service) Changed(ctx context.Context, event events.Kind[itemChange], e records.Entry) {
	if e.Owner == 0 && (e.Kind == records.ModelKind || e.Kind == "loras") {
		s.Store.Models.NamesChanged()
		tidyCtx := s.Context
		if tidyCtx == nil {
			tidyCtx = context.WithoutCancel(ctx)
		}
		s.GoTask(func() { s.References.Tidy(tidyCtx) })
	}
	payload := itemChange{e.ID, e.Kind, e.Version}
	if e.Owner != 0 {
		event.Publish(s.Publish, e.Owner, payload)
		return
	}
	if accounts, err := s.Store.Accounts.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, id := range accounts {
			event.Publish(s.Publish, id, payload)
		}
	}
}
