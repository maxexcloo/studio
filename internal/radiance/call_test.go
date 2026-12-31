package radiance

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// kept is what a store kept of each text model, read once the calls are over.
func kept(t *testing.T, db *store.Store) map[string]statistics.ModelPerformance {
	t.Helper()
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	rows, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]statistics.ModelPerformance{}
	for _, r := range rows {
		out[r.Model+" "+r.Kind] = r
	}
	return out
}

func callStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

// A call that begins with the cloud model and ends with Radiance's is one call, retried, of the
// first; what each was chosen for is kept.
func TestACallCountsEveryRequestItTook(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"text\\\":\\\"a\\\"}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	db := callStore(t)
	client := New(server.URL, "")
	client.Samples = Recording(db.Statistics)
	open := Model{ID: "open", State: "resident"}
	open.Capabilities.Chat = true
	var fail error
	a := &Assistant{Model: "cloud/text", CloudChat: func(ctx context.Context, model string, _ []ChatMessage) (string, error) {
		ctx, done := Asking(ctx, model)
		defer done()
		Record(ctx, db.Statistics, statistics.ModelSample{Model: model, Provider: provenance.ProviderCloud, Kind: Job(ctx), Succeeded: fail == nil})
		return `{"text":"a"}`, fail
	}}
	write := func(refuseFirst bool) {
		t.Helper()
		if _, err := Write(WithJob(t.Context(), "title"), nil, func(ctx context.Context, messages []ChatMessage) (string, error) {
			return a.Answer(ctx, client, Listed([]Model{open}), messages, false)
		}, func(*struct{ Text string }) string {
			if refuseFirst {
				refuseFirst = false
				return "Again."
			}
			return ""
		}); err != nil {
			t.Fatal(err)
		}
	}
	write(false)
	write(false)
	write(true)
	fail = &remote.Error{Status: 503}
	write(false)
	// The cloud model rests now, so this call starts with Radiance's.
	write(false)
	got := kept(t, db)
	cloud, local := got["cloud/text title"], got["open title"]
	if cloud.Samples != 5 || cloud.RetryRate != 0.5 || len(cloud.Reasons) != 1 || cloud.Reasons[0] != statistics.ReasonDefault {
		t.Errorf("want 2 of the cloud model's 4 calls retried, got %+v", cloud)
	}
	if local.Samples != 2 || local.RetryRate != 0 || len(local.Reasons) != 1 || local.Reasons[0] != statistics.ReasonOpen {
		t.Errorf("want one call of the open model's own, got %+v", local)
	}
}

// A request that ran out of its own time isn't kept, but makes the next one a second try.
func TestARequestOutOfTimeCountsOnceFollowed(t *testing.T) {
	t.Parallel()
	db := callStore(t)
	ask := func(ctx context.Context, model string) {
		ctx, done := Asking(ctx, model)
		defer done()
		Record(ctx, db.Statistics, statistics.ModelSample{Model: model, Kind: Job(ctx), Succeeded: true})
	}
	late, cancel := context.WithDeadlineCause(t.Context(), time.Now().Add(-time.Second), errors.New("late"))
	defer cancel()
	ctx, done := WithCall(t.Context())
	slow := context.WithValue(late, callKey{}, callOf(ctx))
	ask(slow, "slow")
	ask(ctx, "second")
	done()
	ctx, done = WithCall(t.Context())
	ask(ctx, "alone")
	ask(context.WithValue(late, callKey{}, callOf(ctx)), "slow")
	done()
	got := kept(t, db)
	if _, ok := got["slow chat"]; ok || got["second chat"].RetryRate != 1 || got["alone chat"].RetryRate != 0 {
		t.Errorf("got %+v", got)
	}
}

func TestChoicesSayWhy(t *testing.T) {
	t.Parallel()
	resident := func(id string) Model {
		m := Model{ID: id, State: "resident"}
		m.Capabilities.Chat = true
		return m
	}
	a := &Assistant{Model: "usual", Away: "away", Unattended: func(context.Context) bool { return true }}
	background := WithBackground(t.Context())
	for name, c := range map[string]struct {
		ctx       context.Context
		models    []Model
		preferred string
		model     string
		why       statistics.ModelReason
	}{
		"default":    {t.Context(), []Model{resident("other"), resident("usual")}, "", "usual", statistics.ReasonDefault},
		"away":       {background, []Model{resident("usual"), resident("away")}, "", "away", statistics.ReasonAway},
		"dream":      {WithSteadyModel(background), []Model{resident("usual"), resident("away")}, "", "away", statistics.ReasonDream},
		"open":       {t.Context(), []Model{resident("other")}, "", "other", statistics.ReasonOpen},
		"uncensored": {WithPreferred(t.Context(), Choice{Model: resident("own")}), []Model{resident("usual"), resident("own")}, "", "own", statistics.ReasonUncensored},
	} {
		ctx, done := WithCall(c.ctx)
		model, _ := a.Local(ctx, c.models, c.preferred, true)
		Asking(ctx, model)
		if got := callOf(ctx).now; model != c.model || got != c.why {
			t.Errorf("%s: chose %s for %s", name, model, got)
		}
		done()
	}
	ctx, done := WithCall(t.Context())
	defer done()
	Asking(ctx, "typed")
	if got := callOf(ctx).now; got != statistics.ReasonNamed {
		t.Errorf("a named model was chosen for %s", got)
	}
	Asking(Because(ctx, "typed", statistics.ReasonIdle), "typed")
	if got := callOf(ctx).now; got != statistics.ReasonIdle {
		t.Errorf("a chore's model was chosen for %s", got)
	}
	NoteRefused(ctx, "typed-uncensored")
	if got := callOf(ctx).now; got != statistics.ReasonRefused {
		t.Errorf("a refusal's model was chosen for %s", got)
	}
}
