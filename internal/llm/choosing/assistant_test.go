package choosing

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http/httptest"
	"syscall"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/remote"
)

// A text model's outage leaves the cloud model that reads images asked, which reads them in its
// place while a person is here.
func TestCloudOutageRestsOnlyThatModel(t *testing.T) {
	t.Parallel()
	text, vision := radiance.Model{ID: "cloud/text"}, radiance.Model{ID: "cloud/vision"}
	vision.Capabilities.ImageInput = true
	a := &Assistant{Model: "cloud/text", CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{text, vision}, nil },
		CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
			if model == "cloud/text" {
				return "", &remote.Error{Status: 500}
			}
			return "seen", nil
		}}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err != nil || !a.CloudOut(t.Context()) {
		t.Fatalf("an out text model should rest: %v %v", ok, err)
	}
	if reply, ok, err := a.AskVision(t.Context(), nil); !ok || err != nil || reply != "seen" {
		t.Fatalf("the vision model should still answer: %q %v %v", reply, ok, err)
	}
}

// A gateway blip rests briefly; a provider's limit rests until its reset.
func TestCloudBlipsRestBrieflyAndLimitsUntilTheirReset(t *testing.T) {
	t.Parallel()
	var failure error
	a := &Assistant{Model: "cloud/text", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
		return "", failure
	}}
	restFor := func(err error) time.Duration {
		t.Helper()
		failure = err
		if _, ok, _ := a.AskCloud(t.Context(), nil); ok {
			t.Fatal("the model should be out")
		}
		rest := time.Until(a.until["cloud/text"])
		delete(a.until, "cloud/text")
		return rest
	}
	for _, blip := range []error{&net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}, fmt.Errorf("read: %w", io.EOF)} {
		if rest := restFor(blip); rest > blipRest || rest < blipRest-time.Second {
			t.Fatalf("%v rested %v", blip, rest)
		}
	}
	if rest := restFor(&remote.Error{Status: 503}); rest > blipRest || rest < blipRest-time.Second {
		t.Fatalf("a restarting gateway rested %v", rest)
	}
	if rest := restFor(&remote.Error{Status: 429, RetryAfter: 2 * time.Hour}); rest < time.Hour {
		t.Fatalf("a limit should rest until its reset, rested %v", rest)
	}
	if rest := restFor(&remote.Error{Status: 429}); rest < cloudRest-time.Second {
		t.Fatalf("a limit without a reset should rest cloudRest, rested %v", rest)
	}
	failure = &remote.Error{Status: 401}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err == nil || a.CloudOut(t.Context()) {
		t.Fatalf("a rejected key should fail without resting: %v %v", ok, err)
	}
}

// Background work goes to the away model only while nobody is here, and back to the attended
// model the moment someone queues work; what a person asks for always uses the attended model.
func TestBackgroundWorkSwitchesToTheAwayModelWhileNobodyIsHere(t *testing.T) {
	away := true
	var asked []string
	a := &Assistant{Model: "cloud/text", Away: "local-chat", Unattended: func(context.Context) bool { return away },
		CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
			asked = append(asked, model)
			return "ok", nil
		}}
	cold := radiance.Model{ID: "local-chat", State: "cold"}
	cold.Capabilities.Chat = true
	background := radiance.WithBackground(t.Context())
	if _, ok, _ := a.AskCloud(background, nil); ok || len(asked) != 0 {
		t.Fatalf("background work while away should skip the cloud model, asked %v", asked)
	}
	if model, ok := a.Local(background, []radiance.Model{cold}, "", false); !ok || model != "local-chat" {
		t.Fatalf("background work while away should load the away model, got %q", model)
	}
	if status := a.Status(t.Context()); !status.Away || status.Model != "local-chat" || status.Done != 1 {
		t.Fatalf("status while away: %+v", status)
	}
	if _, ok, _ := a.AskCloud(t.Context(), nil); !ok || len(asked) != 1 {
		t.Fatal("what a person asks for should use the attended model while away")
	}
	away = false
	if _, ok, _ := a.AskCloud(background, nil); !ok || len(asked) != 2 {
		t.Fatal("background work should go back to the attended model once someone is here")
	}
	if model, ok := a.Local(background, []radiance.Model{cold}, "", false); ok {
		t.Fatalf("background work shouldn't load the away model while someone is here, got %q", model)
	}
	// Nor does it use a model Radiance already holds, which is the person's while they are here.
	warm := radiance.Model{ID: "local-vision", State: "resident"}
	warm.Capabilities.Chat, warm.Capabilities.ImageInput = true, true
	if model, ok := a.Local(background, []radiance.Model{warm}, "", false); ok {
		t.Fatalf("background work shouldn't use a resident model while someone is here, got %q", model)
	}
	if model, ok := a.LocalVision(background, []radiance.Model{warm}, false); ok {
		t.Fatalf("background work shouldn't read images on a resident model while someone is here, got %q", model)
	}
	if model, ok := a.Local(t.Context(), []radiance.Model{warm}, "", false); !ok || model != "local-vision" {
		t.Fatalf("what a person asks for should use the resident model, got %q", model)
	}
	if status := a.Status(t.Context()); status.Away || status.Model != "cloud/text" {
		t.Fatalf("status while here: %+v", status)
	}
}

// A cloud gateway outage while listing models lets AskVision fall back rather than fail.
func TestAskVisionFallsBackOnGatewayOutage(t *testing.T) {
	a := &Assistant{
		Model:       "cloud/text",
		CloudModels: func(context.Context) ([]radiance.Model, error) { return nil, &remote.Error{Status: 503} },
	}
	if _, ok, err := a.AskVision(t.Context(), nil); ok || err != nil {
		t.Fatalf("a gateway outage should fall back: %v %v", ok, err)
	}
	a.CloudModels = func(context.Context) ([]radiance.Model, error) { return nil, &remote.Error{Status: 401} }
	if _, ok, err := a.AskVision(t.Context(), nil); ok || err == nil {
		t.Fatalf("a rejected key should return its error: %v %v", ok, err)
	}
}

// A caller whose own time is already spent rests nothing: only CloudWait running out is an outage.
func TestCloudAskOutOfItsCallersTimeRestsNothing(t *testing.T) {
	a := &Assistant{Model: "cloud/text", CloudChat: func(ctx context.Context, _ string, _ []radiance.ChatMessage) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	}}
	ctx, cancel := context.WithTimeout(t.Context(), time.Millisecond)
	defer cancel()
	if _, ok, err := a.AskCloud(ctx, nil); ok || err == nil || a.CloudOut(t.Context()) {
		t.Fatalf("a caller out of time should rest nothing: %v %v out=%v", ok, err, a.CloudOut(t.Context()))
	}
}

// A cloud model configured without a chat gateway falls back cleanly instead of panicking.
func TestCloudModelWithoutGatewayFallsBack(t *testing.T) {
	a := &Assistant{Model: "cloud/text"}
	if !a.CloudOut(t.Context()) {
		t.Fatal("CloudOut should be true without CloudChat")
	}
	if _, ok, err := a.AskCloud(t.Context(), nil); ok || err != nil {
		t.Fatalf("AskCloud without CloudChat: ok=%v err=%v", ok, err)
	}
	if a.ReadsImages(t.Context(), nil) {
		t.Fatal("ReadsImages should be false without CloudChat")
	}
}

// An account's uncensored model goes first, reads images only where it can, leaves Radiance to
// whoever is here, and gives way to the usual model when it fails.
func TestPreferredModelGoesFirst(t *testing.T) {
	t.Parallel()
	usual, open, local := radiance.Model{ID: "cloud/text"}, radiance.Model{ID: "cloud/text-uncensored"}, radiance.Model{ID: "local", State: "resident"}
	usual.Capabilities.ImageInput, local.Capabilities.Chat = true, true
	var fail error
	here := false
	a := &Assistant{Model: "cloud/text", CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{usual, open}, nil },
		Unattended: func(context.Context) bool { return !here },
		CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
			if model == open.ID && fail != nil {
				return "", fail
			}
			return model, nil
		}}
	ask := func(ctx context.Context, want string, wantOK bool) {
		t.Helper()
		if got, ok, err := a.AskCloud(ctx, nil); got != want || ok != wantOK || err != nil {
			t.Errorf("asked %q %v %v, want %q %v", got, ok, err, want, wantOK)
		}
	}
	ask(t.Context(), "cloud/text", true)
	cloud := WithPreferred(t.Context(), Choice{Model: open})
	ask(cloud, open.ID, true)
	if got, _, _ := a.AskVision(cloud, nil); got != "cloud/text" {
		t.Errorf("a model that can't read images was shown one: %q", got)
	}
	own := radiance.WithBackground(WithPreferred(t.Context(), Choice{Model: local}))
	ask(own, "", false)
	if got, ok := a.Local(own, []radiance.Model{local}, "", false); !ok || got != "local" {
		t.Errorf("nobody is here, yet %q %v writes", got, ok)
	}
	here = true
	ask(own, "cloud/text", true)
	// A failure that isn't an outage gives way once; an outage rests the model.
	fail = &remote.Error{Status: 400}
	ask(cloud, "cloud/text", true)
	if a.Preferred(cloud).ID != open.ID {
		t.Error("a refused request rested the model")
	}
	fail = &remote.Error{Status: 503}
	ask(cloud, "cloud/text", true)
	if got := a.Preferred(cloud).ID; got != "" {
		t.Errorf("an out model is still preferred: %q", got)
	}
}

// Dream's writer and the others the assistant answers for leave an account's own Radiance model that
// has to load for the usual cloud one, without asking Radiance where its card says so, and turn to
// Radiance only while the cloud is out, found out before or during the call.
func TestAnswerLeavesALoadingPreferredModel(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		// listed is the state the caller's list gives, and out whether the cloud fails.
		listed string
		out    bool
		asked  int32
		want   string
	}{
		"known cold": {"cold", false, 0, "cloud/text"},
		"stale":      {"resident", false, 1, "cloud/text"},
		"cloud out":  {"resident", true, 2, "Ready."},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			fake, asked := radiancefake.Counted(radiancefake.Cold(300*time.Millisecond, 10*time.Millisecond))
			upstream := httptest.NewServer(fake)
			defer upstream.Close()
			own := radiance.Model{ID: radiancefake.ChatModel, State: "resident"}
			own.Capabilities.Chat = true
			listed := own
			listed.State = c.listed
			a := &Assistant{Model: "cloud/text", CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
				if c.out {
					return "", &radiance.HTTPError{Status: 503}
				}
				return model, nil
			}}
			ctx := WithPreferred(radiance.WithBackground(t.Context()), Choice{Model: own})
			answer := func() {
				t.Helper()
				reply, err := a.Answer(ctx, radiance.New(upstream.URL, ""), Listed([]radiance.Model{listed}), []radiance.ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, false)
				if err != nil || reply != c.want {
					t.Fatalf("%q answered, want %q: %v", reply, c.want, err)
				}
			}
			answer()
			if got := asked.Load(); got != c.asked {
				t.Errorf("Radiance was asked %d times, want %d", got, c.asked)
			}
			if c.out {
				if answer(); asked.Load() != c.asked+1 {
					t.Error("a resting cloud didn't leave the reply to Radiance alone")
				}
			}
		})
	}
}
