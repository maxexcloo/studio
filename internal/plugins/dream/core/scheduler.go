package core

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"
)

type Scheduler struct {
	mu      sync.Mutex
	Waiting map[int64]time.Time
	wake    chan struct{}
}

func NewScheduler() Scheduler {
	return Scheduler{Waiting: make(map[int64]time.Time), wake: make(chan struct{}, 1)}
}

func (s *Scheduler) Signal(id int64) { s.Schedule(id, time.Time{}) }

func (s *Scheduler) SignalWaiting() {
	s.mu.Lock()
	for id := range s.Waiting {
		s.Waiting[id] = time.Time{}
	}
	n := len(s.Waiting)
	s.mu.Unlock()
	if n > 0 {
		select {
		case s.wake <- struct{}{}:
		default:
		}
	}
}

func (s *Scheduler) Schedule(id int64, at time.Time) {
	s.mu.Lock()
	if existing, ok := s.Waiting[id]; !ok || at.Before(existing) {
		s.Waiting[id] = at
	}
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Scheduler) Ready(active map[int64]bool) (int64, time.Time, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var earliest time.Time
	now := time.Now()
	for id, at := range s.Waiting {
		if active[id] {
			continue
		}
		if !at.After(now) {
			delete(s.Waiting, id)
			return id, time.Time{}, true
		}
		if earliest.IsZero() || at.Before(earliest) {
			earliest = at
		}
	}
	return 0, earliest, false
}

func (s *Scheduler) Run(ctx context.Context, initialise func(context.Context) error, step func(context.Context, int64) error) {
	const parallel = 4
	if err := initialise(ctx); err != nil && ctx.Err() == nil {
		slog.Warn("Read Dream accounts", "error", err)
		s.Schedule(0, time.Now().Add(time.Second))
	}
	type result struct {
		id  int64
		err error
	}
	done := make(chan result, parallel)
	active := map[int64]bool{}
	retries := map[int64]int{}
	var wg sync.WaitGroup
	defer wg.Wait()
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	for ctx.Err() == nil {
		var due <-chan time.Time
		if len(active) < parallel {
			id, at, ok := s.Ready(active)
			if ok {
				active[id] = true
				wg.Go(func() {
					if id == 0 {
						done <- result{id, initialise(ctx)}
						return
					}
					done <- result{id, step(ctx, id)}
				})
				continue
			}
			if !at.IsZero() {
				timer.Reset(time.Until(at))
				due = timer.C
			}
		}
		select {
		case <-ctx.Done():
		case <-s.wake:
		case <-due:
		case completed := <-done:
			delete(active, completed.id)
			err := completed.err
			if err == nil || errors.Is(err, ErrConflict) {
				delete(retries, completed.id)
				break
			}
			if !errors.Is(err, ErrRetry) && ctx.Err() == nil {
				slog.Warn("Refresh Dream", "account", completed.id, "error", err)
			}
			delay := time.Second << min(retries[completed.id], 6)
			retries[completed.id] = min(retries[completed.id]+1, 6)
			s.Schedule(completed.id, time.Now().Add(delay))
		}
		timer.Stop()
	}
}
