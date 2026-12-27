package plugin

import (
	"context"
	"time"
)

type zoneKey struct{}

// WithZone gives work done for a browser its time zone, such as Australia/Sydney; one the server
// doesn't know leaves Zone's fallback.
func WithZone(ctx context.Context, name string) context.Context {
	zone, err := time.LoadLocation(name)
	if name == "" || err != nil {
		return ctx
	}
	return context.WithValue(ctx, zoneKey{}, zone)
}

// Zone is the time zone a person's days are read in: their browser's, else the one Upkeep keeps,
// else the server's.
func (s Services) Zone(ctx context.Context) *time.Location {
	if zone, ok := ctx.Value(zoneKey{}).(*time.Location); ok {
		return zone
	}
	if s.Switches.Timezone != "" {
		if zone, err := time.LoadLocation(s.Switches.Timezone); err == nil {
			return zone
		}
	}
	return time.Local
}
