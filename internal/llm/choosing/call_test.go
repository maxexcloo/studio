package choosing

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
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
	client := radiance.New(server.URL, "")
	client.Samples = asking.Recording(db.Statistics)
	open := radiance.Model{ID: "open", State: "resident"}
	open.Capabilities.Chat = true
	var fail error
	a := &Assistant{Model: "cloud/text", CloudChat: func(ctx context.Context, model string, _ []radiance.ChatMessage) (string, error) {
		ctx, done := asking.Asking(ctx, model)
		defer done()
		asking.Record(ctx, db.Statistics, statistics.ModelSample{Model: model, Provider: provenance.ProviderCloud, Kind: asking.Job(ctx), Succeeded: fail == nil})
		return `{"text":"a"}`, fail
	}}
	write := func(refuseFirst bool) {
		t.Helper()
		if _, _, err := asking.Write(asking.WithJob(t.Context(), "title"), nil, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			return a.Answer(ctx, client, Listed([]radiance.Model{open}), messages, false)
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

func TestChoicesSayWhy(t *testing.T) {
	t.Parallel()
	db, want := callStore(t), map[string]statistics.ModelReason{}
	resident := func(id string) radiance.Model {
		m := radiance.Model{ID: id, State: "resident"}
		m.Capabilities.Chat = true
		return m
	}
	a := &Assistant{Model: "usual", Away: "away", Unattended: func(context.Context) bool { return true }}
	background := radiance.WithBackground(t.Context())
	for name, c := range map[string]struct {
		ctx       context.Context
		models    []radiance.Model
		preferred string
		model     string
		why       statistics.ModelReason
	}{
		"default":    {t.Context(), []radiance.Model{resident("other"), resident("usual")}, "", "usual", statistics.ReasonDefault},
		"away":       {background, []radiance.Model{resident("usual"), resident("away")}, "", "away", statistics.ReasonAway},
		"dream":      {WithSteadyModel(background), []radiance.Model{resident("usual"), resident("away")}, "", "away", statistics.ReasonDream},
		"open":       {t.Context(), []radiance.Model{resident("other")}, "", "other", statistics.ReasonOpen},
		"uncensored": {WithPreferred(t.Context(), Choice{Model: resident("own")}), []radiance.Model{resident("usual"), resident("own")}, "", "own", statistics.ReasonUncensored},
	} {
		ctx, done := asking.WithCall(asking.WithJob(c.ctx, name))
		model, _ := a.Local(ctx, c.models, c.preferred, true)
		asking.Asking(ctx, model)
		asking.Record(ctx, db.Statistics, statistics.ModelSample{Model: model, Kind: name, Succeeded: true})
		done()
		if model != c.model {
			t.Errorf("%s: chose %s", name, model)
		}
		want[model+" "+name] = c.why
	}
	got := kept(t, db)
	for call, why := range want {
		if reasons := got[call].Reasons; len(reasons) != 1 || reasons[0] != why {
			t.Errorf("%s was chosen for %v, want %s", call, reasons, why)
		}
	}
}
