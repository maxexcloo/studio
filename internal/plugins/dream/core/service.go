// Package core is what every part of Dream builds on: Studio's services, the account's settings and state,
// its daily allowance, the models Dream may use and the schedulers that wake it.
package core

import (
	"context"
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Service is what Dream's parts share, embedded in each one's own Service. Dream has one.
type Service struct {
	plugin.Services
	wire.Settings
	// Hours are when Dream may start work (Settings.Window).
	Hours radiance.Window
	// Scheduler wakes an account's worker, Proposals its suggestions and Quality its checks.
	Scheduler
	Proposals *Scheduler
	Quality   *Scheduler
	// ReadModels reads Library's model records; nil reads the store's.
	ReadModels func(context.Context) ([]models.DreamModel, error)
	wgMu       sync.Mutex
	stopping   bool
	wg         sync.WaitGroup
}

// GoTask runs fn beside Dream's work, unless Studio is stopping, which waits for it.
func (s *Service) GoTask(fn func()) {
	s.wgMu.Lock()
	defer s.wgMu.Unlock()
	if !s.stopping {
		s.wg.Go(fn)
	}
}

func (s *Service) Shutdown(ctx context.Context) {
	<-ctx.Done()
	s.wgMu.Lock()
	s.stopping = true
	s.wgMu.Unlock()
	s.wg.Wait()
}
