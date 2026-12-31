package upkeep

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

const cloudEmbedder = "cloud/embedder"

// hostedClient is a Radiance client whose gateway answers with handler; Radiance itself must never
// be asked.
func hostedClient(t *testing.T, handler http.HandlerFunc) *radiance.Client {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("Radiance was asked for %s", r.URL.Path)
	}))
	gateway := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	t.Cleanup(gateway.Close)
	client := radiance.New(server.URL, "")
	client.Gateway = radiance.NewGateway(gateway.URL, "key")
	return client
}

func TestCloudRefusalsSayWhetherTheItemIsAtFault(t *testing.T) {
	for _, c := range []struct {
		status        int
		message       string
		wait          bool
		administrator string
	}{
		{403, "model_blocked: not allowed for virtual key", true, "The cloud gateway doesn't allow Studio's key this embedding model"},
		{401, "missing", true, "The cloud gateway doesn't accept Studio's key"},
		{402, "top up at https://billing.example.test", true, radiance.BillingErrorMessage},
		{500, "embedding is not supported by fixture provider", true, "The cloud gateway can't make embeddings of text and images with this model"},
		{502, "bad upstream", true, radiance.GatewayErrorMessage},
		{429, "slow down", true, ""},
		{503, "busy", true, ""},
		{403, "blocked by the content filter", false, "The cloud provider refused an item"},
		{400, "could not read the image", false, "The cloud provider refused an item"},
	} {
		client := hostedClient(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(c.status)
			fmt.Fprintf(w, `{"error":{"message":%q}}`, c.message)
		})
		_, err := client.Embed(t.Context(), cloudEmbedder, []string{"gum trees"})
		if err == nil || radiance.Busy(err) != c.wait || refusalReason(err) != c.administrator {
			t.Errorf("%d %s: waits %v, says %q (%v)", c.status, c.message, radiance.Busy(err), refusalReason(err), err)
		}
	}
	_, err := radiance.New("http://127.0.0.1:1", "").Embed(t.Context(), cloudEmbedder, []string{"gum trees"})
	if !radiance.Busy(err) || !strings.Contains(refusalReason(err), "off") {
		t.Errorf("without a gateway: %v", err)
	}
}

func TestCloudWorkSkipsTheFleetButKeepsItsPaceAndBacksOff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := New(func(context.Context) (radiance.Fleet, error) {
			t.Error("cloud work read Radiance's fleet")
			return radiance.Fleet{}, errors.New("no fleet")
		}, Window{}, 12)
		start := time.Now()
		do := func(answer error) time.Duration {
			var at time.Duration
			err := b.Do(t.Context(), Embedding, cloudEmbedder, func(context.Context) error {
				at = time.Since(start)
				return answer
			})
			if !errors.Is(err, answer) {
				t.Fatal(err)
			}
			return at
		}
		if first, second := do(nil), do(&radiance.HTTPError{Status: 429, RetryAfter: time.Minute}); first != 0 || second != 5*time.Second {
			t.Fatalf("requests at %v and %v, want 0s and 5s", first, second)
		}
		if at := do(&radiance.HTTPError{Status: 403, Withheld: true}); at != 65*time.Second {
			t.Fatalf("asked %v in, before Retry-After", at)
		}
		if b.CloudRefusal() == "" {
			t.Fatal("a refused model gave administrators no reason")
		}
		if at := do(nil); at < 90*time.Second || b.CloudRefusal() != "" {
			t.Fatalf("asked again at %v; reason %q", at, b.CloudRefusal())
		}
	})
}
