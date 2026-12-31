package cloud

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
)

// gatewayMetrics reads what Bifrost, as the chat gateway, has measured of every client's requests
// from its Prometheus endpoint, at most once a minute.
type gatewayMetrics struct {
	url, header, token string
	client             *http.Client
	mu                 sync.Mutex
	fetching           chan struct{}
	current            []plugin.Traffic
	err                error
	until              time.Time
}

// maxMetrics bounds a reading; Bifrost's labels multiply its series.
const maxMetrics = 32 << 20

func (g chatGateway) metrics() (*gatewayMetrics, error) {
	if g.MetricsURL == "" {
		return nil, nil
	}
	u, err := url.Parse(g.MetricsURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("chat.metrics-url: provide an HTTP or HTTPS URL")
	}
	m := &gatewayMetrics{url: g.MetricsURL, header: g.MetricsHeader, client: &http.Client{Timeout: 5 * time.Second, CheckRedirect: remote.FollowSameHost}}
	if g.MetricsTokenEnv != "" {
		token, err := plugin.Env("chat.metrics-token-env", g.MetricsTokenEnv)
		if err != nil {
			return nil, err
		}
		m.token = token
		if m.header == "" {
			m.header, m.token = "Authorization", "Bearer "+token
		}
	}
	return m, nil
}

// read is the last minute's reading; a failed one is kept as long, so a gateway that is down
// doesn't hold up every request. Concurrent callers share one fetch without holding mu across HTTP.
func (m *gatewayMetrics) read(ctx context.Context) ([]plugin.Traffic, error) {
	for {
		m.mu.Lock()
		if time.Now().Before(m.until) {
			current, err := m.current, m.err
			m.mu.Unlock()
			return current, err
		}
		if wait := m.fetching; wait != nil {
			m.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		done := make(chan struct{})
		m.fetching = done
		m.mu.Unlock()

		current, err := m.fetch(context.WithoutCancel(ctx))
		if err != nil {
			slog.Warn("read cloud gateway metrics", "error", err)
		}

		m.mu.Lock()
		m.current, m.err, m.until, m.fetching = current, err, time.Now().Add(time.Minute), nil
		close(done)
		m.mu.Unlock()
		return current, err
	}
}

func (m *gatewayMetrics) fetch(ctx context.Context) ([]plugin.Traffic, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, m.url, nil)
	if err != nil {
		return nil, err
	}
	if m.token != "" {
		request.Header.Set(m.header, m.token)
	}
	response, err := m.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the gateway's metrics answered HTTP %d", response.StatusCode)
	}
	return traffic(io.LimitReader(response.Body, maxMetrics))
}

// traffic adds up Bifrost's series by model, under the alias asked for where there was one.
func traffic(r io.Reader) ([]plugin.Traffic, error) {
	type sums map[string]float64
	models := map[string]sums{}
	scanner := bufio.NewScanner(r)
	scanner.Buffer(nil, 1<<20)
	for scanner.Scan() {
		name, labels, value, ok := sample(scanner.Text())
		if !ok || !slices.Contains(bifrostSeries, name) || labels["is_success"] == "false" {
			continue
		}
		model := labels["alias"]
		if model == "" {
			if model = labels["model"]; model == "" {
				continue
			}
			if provider := labels["provider"]; provider != "" {
				model = provider + "/" + model
			}
		}
		model = modelnames.CloudID(model)
		if models[model] == nil {
			models[model] = sums{}
		}
		models[model][name] += value
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	out := []plugin.Traffic{}
	for _, model := range slices.Sorted(maps.Keys(models)) {
		s := models[model]
		// average is a histogram's mean in seconds, nil before its first observation.
		average := func(name string) *float64 {
			if s[name+"_count"] == 0 {
				return nil
			}
			v := s[name+"_sum"] / s[name+"_count"]
			return &v
		}
		scaled := func(v *float64) *float64 {
			if v != nil {
				*v *= 1000
			}
			return v
		}
		t := plugin.Traffic{Model: model, TTFTMs: scaled(average("bifrost_stream_first_token_latency_seconds")),
			LatencyMs:   scaled(average("bifrost_upstream_latency_seconds")),
			Requests:    int64(s["bifrost_success_requests_total"] + s["bifrost_error_requests_total"]),
			InputTokens: int64(s["bifrost_input_tokens_total"]), OutputTokens: int64(s["bifrost_output_tokens_total"]),
			CachedTokens: int64(s["bifrost_cache_read_input_tokens_total"]), CostUSD: s["bifrost_cost_total"]}
		if gap := average("bifrost_stream_inter_token_latency_seconds"); gap != nil && *gap > 0 {
			tps := 1 / *gap
			t.DecodeTPS = &tps
		}
		if t.Requests > 0 {
			t.ErrorRate = s["bifrost_error_requests_total"] / float64(t.Requests)
		}
		out = append(out, t)
	}
	return out, nil
}

var bifrostSeries = []string{
	"bifrost_cache_read_input_tokens_total", "bifrost_cost_total", "bifrost_error_requests_total",
	"bifrost_input_tokens_total", "bifrost_output_tokens_total",
	"bifrost_stream_first_token_latency_seconds_count", "bifrost_stream_first_token_latency_seconds_sum",
	"bifrost_stream_inter_token_latency_seconds_count", "bifrost_stream_inter_token_latency_seconds_sum",
	"bifrost_success_requests_total", "bifrost_upstream_latency_seconds_count", "bifrost_upstream_latency_seconds_sum",
}

// sample reads one line of Prometheus's text format; comments, blank lines, malformed lines and
// values that aren't finite are no sample.
func sample(line string) (name string, labels map[string]string, value float64, ok bool) {
	line = strings.TrimSpace(line)
	if line == "" || line[0] == '#' {
		return
	}
	end := strings.IndexAny(line, "{ \t")
	if end < 0 {
		return
	}
	name, rest := line[:end], line[end:]
	labels = map[string]string{}
	if rest[0] == '{' {
		rest = rest[1:]
		for {
			rest = strings.TrimLeft(rest, ", \t")
			if after, closed := strings.CutPrefix(rest, "}"); closed {
				rest = after
				break
			}
			key, quoted, found := strings.Cut(rest, `="`)
			if !found {
				return
			}
			var text strings.Builder
			i := 0
			for ; i < len(quoted) && quoted[i] != '"'; i++ {
				if quoted[i] == '\\' && i+1 < len(quoted) {
					if i++; quoted[i] == 'n' {
						text.WriteByte('\n')
						continue
					}
				}
				text.WriteByte(quoted[i])
			}
			if i == len(quoted) {
				return
			}
			labels[strings.TrimSpace(key)], rest = text.String(), quoted[i+1:]
		}
	}
	// A timestamp may follow the value.
	fields := strings.Fields(rest)
	if len(fields) == 0 {
		return
	}
	value, err := strconv.ParseFloat(fields[0], 64)
	return name, labels, value, err == nil && !math.IsNaN(value) && !math.IsInf(value, 0)
}
