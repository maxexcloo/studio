package asking

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A reply left where its model has to load ends at once, unasked where its card says so, one kept waits the load out, and a limit ends a
// load that never does, however often Radiance says it is still loading.
func TestBeginLeavesALoadOrWaitsItOut(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		load, limit time.Duration
		leave       bool
		state       string
		asked       int32
		want        error
	}{
		"left":            {time.Hour, time.Minute, true, "resident", 1, errCold},
		"no state":        {time.Hour, time.Minute, true, "", 1, errCold},
		"unknown state":   {time.Hour, time.Minute, true, "warming", 1, errCold},
		"known cold":      {time.Hour, time.Minute, true, "cold", 0, errCold},
		"already loading": {time.Hour, time.Minute, true, "loading", 0, errCold},
		"closing":         {time.Hour, time.Minute, true, "closing", 0, errCold},
		"failed":          {time.Hour, time.Minute, true, "failed", 0, errCold},
		"parked":          {time.Hour, time.Minute, true, "parked", 0, errCold},
		"waited out":      {300 * time.Millisecond, time.Minute, false, "cold", 1, nil},
		"unlimited":       {300 * time.Millisecond, 0, false, "cold", 1, nil},
		"never open":      {time.Hour, 300 * time.Millisecond, false, "cold", 1, errSlow},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			fake, asked := radiancefake.Counted(radiancefake.Cold(c.load, 10*time.Millisecond))
			upstream := httptest.NewServer(fake)
			defer upstream.Close()
			client := radiance.New(upstream.URL, "")
			loading, began := 0, 0
			ctx := radiance.WithBegun(radiance.WithLoading(t.Context(), func(string) { loading++ }), func() { began++ })
			reply, err := Begin(ctx, radiance.Model{ID: radiancefake.ChatModel, State: c.state}, c.limit, c.leave, func(ctx context.Context) (radiance.ChatMessage, error) {
				return Ask(ctx, client, radiancefake.ChatModel, []radiance.ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, nil, nil)
			})
			if !errors.Is(err, c.want) || c.want != nil && !radiance.Busy(err) || c.want == nil && reply.Content != "Ready." {
				t.Fatalf("reply %q: %v, want %v", reply.Content, err, c.want)
			}
			if c.leave != (loading == 0) || (began == 1) != (c.want == nil) {
				t.Errorf("told of %d loads and %d beginnings", loading, began)
			}
			if got := asked.Load(); got != c.asked {
				t.Errorf("Radiance was asked %d times, want %d", got, c.asked)
			}
		})
	}
}
