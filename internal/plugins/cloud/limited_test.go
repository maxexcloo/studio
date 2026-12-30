package cloud

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestOnlyAgentsWorkIsLimited(t *testing.T) {
	for origin, want := range map[string]bool{"": false, provenance.OriginComposer: false, "compare": false, "chat": true, "mcp": true, "dream": true} {
		if got := limited(jobs.Job{Origin: origin}); got != want {
			t.Errorf("origin %q limited %v, want %v", origin, got, want)
		}
	}
	if limited(jobs.Job{Origin: provenance.UpgradeOrigin.Kind, OriginRef: provenance.UpgradeOrigin.Ref}) {
		t.Error("a liked draft's upgrade left its model")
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
	auth401 := &remote.Error{Status: 401, Message: "invalid key sk-secret12345 at https://gw.example.test"}
	if got := userError(auth401).Error(); strings.Contains(got, "sk-secret") || strings.Contains(got, "gw.example.test") {
		t.Fatalf("401 error leaked: %q", got)
	}
	err500 := &remote.Error{Status: 500, Message: "dial tcp 10.0.0.5:8080: refused"}
	if got := userError(err500).Error(); strings.Contains(got, "10.0.0.5") {
		t.Fatalf("500 error leaked: %q", got)
	}
	refusal400 := &remote.Error{Status: 400, Message: "see https://internal.example.test/docs"}
	if got := userError(refusal400).Error(); strings.Contains(got, "internal.example.test") {
		t.Fatalf("400 URL leaked: %q", got)
	}

	for status, want := range map[int]bool{400: true, 422: true, 401: false, 500: false} {
		var permanent failures.Permanent
		if err := (provider{}).rerun(t.Context(), jobs.Job{}, nil, &remote.Error{Status: status, Message: "bad length"}); errors.As(err, &permanent) != want {
			t.Errorf("a cloud %d never runs again: %v, want %v", status, !want, want)
		}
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
	if err := p.Cancel(t.Context(), jobs.Job{RadianceID: "vid-other"}); err != nil || deletes.Load() != 1 {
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
	if got := pollError("expired", nil).Error(); got != "The cloud provider ran out of time on this video — try again: cloud video ended with status expired" {
		t.Fatalf("fallback status lost: %q", got)
	}
	if got := pollError("failed", json.RawMessage(`{"message":"upstream 10.0.0.5:8080 failed at https://internal.example.test"}`)).Error(); got != "The cloud provider could not finish this video — try again or switch models: cloud video ended with status failed" {
		t.Fatalf("internal poll error leaked: %q", got)
	}
}
