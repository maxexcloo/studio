package taste

import (
	"context"
	"errors"
	"log/slog"
	"time"
)

func (s *service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *service) worker(ctx context.Context) {
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	for ctx.Err() == nil {
		worked, next, err := s.cycle(ctx)
		if err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("Taste background work", "error", err)
			next = time.Now().Add(5 * time.Second)
		}
		if worked && err == nil {
			continue
		}
		var due <-chan time.Time
		if !next.IsZero() {
			timer.Reset(time.Until(next))
			due = timer.C
		}
		select {
		case <-ctx.Done():
			return
		case <-s.wake:
		case <-due:
		}
		timer.Stop()
	}
}

// cycle reads the new requests, then groups work by theme, then looks for tidy-ups once nothing else
// is to do.
func (s *service) cycle(ctx context.Context) (bool, time.Time, error) {
	if heard, err := s.preferences.Hear(ctx); heard || err != nil {
		return heard, time.Time{}, err
	}
	grouped, themes, err := s.learnt.ThemesNext(ctx)
	if grouped || err != nil {
		return grouped, time.Time{}, err
	}
	tidied, next, err := s.tidy.Next(ctx)
	if next.IsZero() || !themes.IsZero() && themes.Before(next) {
		next = themes
	}
	return tidied, next, err
}
