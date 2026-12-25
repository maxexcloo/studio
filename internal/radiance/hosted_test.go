package radiance

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const cloudEmbedder = "cloud/embedder"

// hostedClient is a Radiance client whose gateway answers with handler; Radiance itself must never
// be asked.
func hostedClient(t *testing.T, handler http.HandlerFunc) *Client {
	radiance := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("Radiance was asked for %s", r.URL.Path)
	}))
	gateway := httptest.NewServer(handler)
	t.Cleanup(radiance.Close)
	t.Cleanup(gateway.Close)
	client := New(radiance.URL, "")
	client.Gateway = NewGateway(gateway.URL, "key")
	return client
}

func TestCloudEmbeddingsTakeTheGatewaysShape(t *testing.T) {
	var body string
	client := hostedClient(t, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = r.URL.Path + string(raw)
		io.WriteString(w, `{"data":[{"index":0,"embedding":[1,0]}]}`)
	})
	if _, err := client.EmbedImages(t.Context(), cloudEmbedder, []string{"data:image/jpeg;base64,AA=="}); err != nil {
		t.Fatal(err)
	}
	if want := `/v1/embeddings{"model":"cloud/embedder","input":[[{"image":{"data":"data:image/jpeg;base64,AA=="},"type":"image"}]]}`; body != want {
		t.Fatalf("images sent as %s", body)
	}
	if _, err := client.Embed(t.Context(), "cloud/provider/embedder", []string{"gum trees"}); err != nil {
		t.Fatal(err)
	}
	if want := `/v1/embeddings{"model":"provider/embedder","input":["gum trees"]}`; body != want {
		t.Fatalf("text sent as %s", body)
	}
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
		{402, "top up at https://billing.example.test", true, BillingErrorMessage},
		{500, "embedding is not supported by fixture provider", true, "The cloud gateway can't make embeddings of text and images with this model"},
		{502, "bad upstream", true, GatewayErrorMessage},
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
		if err == nil || Busy(err) != c.wait || refusalReason(err) != c.administrator {
			t.Errorf("%d %s: waits %v, says %q (%v)", c.status, c.message, Busy(err), refusalReason(err), err)
		}
	}
	_, err := New("http://127.0.0.1:1", "").Embed(t.Context(), cloudEmbedder, []string{"gum trees"})
	if !Busy(err) || !strings.Contains(refusalReason(err), "off") {
		t.Errorf("without a gateway: %v", err)
	}
}

func TestCloudWorkSkipsTheFleetButKeepsItsPaceAndBacksOff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := NewBackground(func(context.Context) (Fleet, error) {
			t.Error("cloud work read Radiance's fleet")
			return Fleet{}, errors.New("no fleet")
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
		if first, second := do(nil), do(&HTTPError{Status: 429, RetryAfter: time.Minute}); first != 0 || second != 5*time.Second {
			t.Fatalf("requests at %v and %v, want 0s and 5s", first, second)
		}
		if at := do(&HTTPError{Status: 403, Withheld: true}); at != 65*time.Second {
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
