package cloud

import (
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const bifrostFixture = `# HELP bifrost_success_requests_total Successful requests.
# TYPE bifrost_success_requests_total counter
bifrost_success_requests_total{alias="cloud/talker",model="gpt",provider="openai",routing_rule_id="a"} 6
bifrost_success_requests_total{alias="cloud/talker",model="glm",provider="zai",routing_rule_id="b"} 3 1700000000000
bifrost_error_requests_total{alias="cloud/talker",model="glm",provider="zai",status_code="500"} 1
bifrost_success_requests_total{alias="",model="gpt",provider="openai",virtual_key_name="a \"quoted\", {name}\\"} 2
bifrost_stream_first_token_latency_seconds_bucket{alias="cloud/talker",le="+Inf"} 4
bifrost_stream_first_token_latency_seconds_sum{alias="cloud/talker"} 2
bifrost_stream_first_token_latency_seconds_count{alias="cloud/talker"} 4
bifrost_stream_inter_token_latency_seconds_sum{alias="cloud/talker"} 1
bifrost_stream_inter_token_latency_seconds_count{alias="cloud/talker"} 50
bifrost_upstream_latency_seconds_sum{alias="cloud/talker",is_success="true"} 9
bifrost_upstream_latency_seconds_count{alias="cloud/talker",is_success="true"} 6
bifrost_upstream_latency_seconds_sum{alias="cloud/talker",is_success="false"} 900
bifrost_upstream_latency_seconds_count{alias="cloud/talker",is_success="false"} 1
bifrost_input_tokens_total{alias="cloud/talker"} 1.2e+03
bifrost_output_tokens_total{alias="cloud/talker"} 300
bifrost_cache_read_input_tokens_total{alias="cloud/talker"} 400
bifrost_cost_total{alias="cloud/talker"} 0.25
bifrost_cost_total{alias="cloud/talker"} NaN
bifrost_cost_total{alias="unclosed 1
go_goroutines 12
`

func TestTrafficSumsBifrostSeriesByModel(t *testing.T) {
	got, err := traffic(strings.NewReader(bifrostFixture))
	if err != nil || len(got) != 2 {
		t.Fatalf("want the alias and the plain model, got %+v %v", got, err)
	}
	near := func(v *float64, want float64) bool { return v != nil && math.Abs(*v-want) < 1e-9 }
	if plain := got[0]; plain.Model != "cloud/openai/gpt" || plain.Requests != 2 || plain.TTFTMs != nil || plain.DecodeTPS != nil {
		t.Errorf("plain model: %+v", plain)
	}
	if a := got[1]; a.Model != "cloud/talker" || a.Requests != 10 || a.ErrorRate != 0.1 || !near(a.TTFTMs, 500) || !near(a.DecodeTPS, 50) ||
		!near(a.LatencyMs, 1500) || a.InputTokens != 1200 || a.OutputTokens != 300 || a.CachedTokens != 400 || a.CostUSD != 0.25 {
		t.Errorf("alias: %+v", a)
	}
}

func TestGatewayMetricsAreReadOnceAMinuteEvenWhenTheyFail(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("X-Metrics-Key") != "fixture" {
			http.Error(w, "unauthorised", 401)
			return
		}
		fmt.Fprint(w, bifrostFixture)
	}))
	defer server.Close()
	t.Setenv("STUDIO_TEST_METRICS", "fixture")
	for header, works := range map[string]bool{"X-Metrics-Key": true, "": false} {
		calls.Store(0)
		m, err := chatGateway{MetricsURL: server.URL, MetricsTokenEnv: "STUDIO_TEST_METRICS", MetricsHeader: header}.metrics()
		if err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if got, err := m.read(t.Context()); (err == nil) != works || (len(got) == 2) != works {
				t.Errorf("header %q: %+v %v", header, got, err)
			}
		}
		if calls.Load() != 1 {
			t.Errorf("header %q: read %d times", header, calls.Load())
		}
	}
	if m, err := (chatGateway{}).metrics(); m != nil || err != nil {
		t.Errorf("metrics should be off unless set: %v %v", m, err)
	}
}
