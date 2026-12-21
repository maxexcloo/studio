package cloud

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func TestOnlyAgentsWorkIsLimited(t *testing.T) {
	for origin, want := range map[string]bool{"": false, store.OriginComposer: false, "compare": false, "chat": true, "mcp": true, "dream": true} {
		if got := limited(store.Job{Origin: origin}); got != want {
			t.Errorf("origin %q limited %v, want %v", origin, got, want)
		}
	}
}

func TestCloudBillingErrorSanitisedAndCancelSuppressed(t *testing.T) {
	billing := &remote.Error{Status: 402, Message: "Insufficient credits at https://billing.example.test", Detail: `{"error":"Insufficient credits at https://billing.example.test"}`}
	clean := userError(billing)
	if clean.Error() != radiance.BillingErrorMessage || strings.Contains(clean.Error(), "billing.example.test") {
		t.Fatalf("billing error leaked: %q", clean)
	}
	if refusal(billing) != "quota" {
		t.Fatalf("expected quota refusal, got %q", refusal(billing))
	}
	gw502 := &remote.Error{Status: 502, Detail: "Your team has used all available credits https://console.example.test"}
	if refusal(gw502) != "quota" || userError(gw502).Error() != radiance.BillingErrorMessage {
		t.Fatalf("502 billing error not handled: refusal=%q err=%q", refusal(gw502), userError(gw502))
	}

	var deletes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		deletes.Add(1)
		w.WriteHeader(404)
	}))
	defer srv.Close()
	rc, err := remote.New(srv.URL, "k", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	c := &cloud{client: rc}
	p := provider{cloud: c, kind: "video"}
	c.markTerminated("vid-rejected")
	if err := p.Cancel(t.Context(), store.Job{RadianceID: "vid-rejected"}); err != nil || deletes.Load() != 0 {
		t.Fatalf("terminated video should skip DELETE: err=%v deletes=%d", err, deletes.Load())
	}
	if err := p.Cancel(t.Context(), store.Job{RadianceID: "vid-other"}); err != nil || deletes.Load() != 1 {
		t.Fatalf("404 DELETE should be suppressed: err=%v deletes=%d", err, deletes.Load())
	}
}

func TestPollErrorPreservesReasonAndSanitisesBilling(t *testing.T) {
	if got := pollError("failed", json.RawMessage(`{"message":"Generated video rejected by content moderation."}`)).Error(); !strings.Contains(got, "content moderation") {
		t.Fatalf("moderation detail dropped: %q", got)
	}
	if got := pollError("failed", json.RawMessage(`{"message":"Insufficient credits at https://billing.example.test"}`)).Error(); got != radiance.BillingErrorMessage {
		t.Fatalf("billing error not sanitised: %q", got)
	}
	if got := pollError("expired", nil).Error(); got != "cloud video ended with status expired" {
		t.Fatalf("fallback status lost: %q", got)
	}
}
