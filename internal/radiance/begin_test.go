package radiance

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A reply left while its model loads ends at once, one kept waits the load out, and a limit ends a
// load that never does, however often Radiance says it is still loading.
func TestBeginLeavesALoadOrWaitsItOut(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		load, limit time.Duration
		leave       bool
		want        error
	}{
		"left":       {time.Hour, time.Minute, true, errCold},
		"waited out": {300 * time.Millisecond, time.Minute, false, nil},
		"unlimited":  {300 * time.Millisecond, 0, false, nil},
		"never open": {time.Hour, 300 * time.Millisecond, false, errSlow},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			upstream := httptest.NewServer(radiancefake.Cold(c.load, 10*time.Millisecond))
			defer upstream.Close()
			client := New(upstream.URL, "")
			loading, began := 0, 0
			ctx := WithBegun(WithLoading(t.Context(), func(string) { loading++ }), func() { began++ })
			reply, err := Begin(ctx, c.limit, c.leave, func(ctx context.Context) (ChatMessage, error) {
				return client.Chat(ctx, radiancefake.ChatModel, []ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, nil, nil)
			})
			if !errors.Is(err, c.want) || c.want != nil && !Busy(err) || c.want == nil && reply.Content != "Ready." {
				t.Fatalf("reply %q: %v, want %v", reply.Content, err, c.want)
			}
			if c.leave != (loading == 0) || (began == 1) != (c.want == nil) {
				t.Errorf("told of %d loads and %d beginnings", loading, began)
			}
		})
	}
}

// Dream's writer and the others the assistant answers for leave an account's own Radiance model that
// has to load for the usual cloud one, and wait for it only while the cloud is out.
func TestAnswerLeavesALoadingPreferredModel(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.Cold(300*time.Millisecond, 10*time.Millisecond))
	defer upstream.Close()
	own := Model{ID: radiancefake.ChatModel, State: "resident"}
	own.Capabilities.Chat = true
	a := &Assistant{Model: "cloud/text", CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) { return model, nil }}
	ctx := WithPreferred(WithBackground(t.Context()), own)
	answer := func() string {
		t.Helper()
		reply, err := a.Answer(ctx, New(upstream.URL, ""), Listed([]Model{own}), []ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, false)
		if err != nil {
			t.Fatal(err)
		}
		return reply
	}
	if got := answer(); got != "cloud/text" {
		t.Errorf("%q answered beside a loading model", got)
	}
	a.until = map[string]time.Time{"cloud/text": time.Now().Add(time.Minute)}
	if got := answer(); got != "Ready." {
		t.Errorf("%q answered while the cloud is out", got)
	}
}
