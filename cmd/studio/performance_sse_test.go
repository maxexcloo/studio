package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

type perfProgress struct {
	store.Job
	Sequence int   `json:"sequence"`
	Sent     int64 `json:"sent"`
}

func sseBurst(t testing.TB, api perfAPI, burst int) []time.Duration {
	t.Helper()
	const clients = 50
	const events = 100
	opened := make(chan error, clients)
	type delivery struct {
		samples []time.Duration
		err     error
	}
	completed := make(chan delivery, clients)
	for range clients {
		go func() {
			res, err := api.get("/api/events", 0)
			if err != nil {
				opened <- err
				return
			}
			defer res.Body.Close()
			if res.StatusCode != http.StatusOK {
				opened <- fmt.Errorf("SSE returned HTTP %d", res.StatusCode)
				return
			}
			lines := bufio.NewScanner(res.Body)
			var samples []time.Duration
			opened <- nil
			var progress bool
			for lines.Scan() {
				if kind, ok := strings.CutPrefix(lines.Text(), "event: "); ok {
					progress = kind == "job.progress"
				}
				line, ok := strings.CutPrefix(lines.Text(), "data: ")
				if !ok || !progress {
					continue
				}
				arrived := time.Now().UnixNano()
				var p perfProgress
				if err := json.Unmarshal([]byte(line), &p); err != nil {
					completed <- delivery{samples, err}
					return
				}
				if p.Sequence != burst*events+len(samples) {
					completed <- delivery{samples, fmt.Errorf("SSE event out of sequence: got %d, want %d", p.Sequence, burst*events+len(samples))}
					return
				}
				samples = append(samples, time.Duration(arrived-p.Sent))
				if len(samples) == events {
					completed <- delivery{samples, nil}
					return
				}
			}
			completed <- delivery{samples, fmt.Errorf("SSE closed after %d events: %v", len(samples), lines.Err())}
		}()
	}
	for range clients {
		if err := <-opened; err != nil {
			t.Fatal(err)
		}
	}
	for i := range events {
		value := perfProgress{Job: store.Job{ID: 1, Kind: "image", Model: "fixture-image", Status: "running", Progress: i, ResultIDs: []int64{}},
			Sequence: burst*events + i, Sent: time.Now().UnixNano()}
		if err := api.hub.Publish(1, "job.progress", value); err != nil {
			t.Fatal(err)
		}
	}
	all := make([]time.Duration, 0, clients*events)
	for range clients {
		d := <-completed
		if d.err != nil {
			t.Fatal(d.err)
		}
		all = append(all, d.samples...)
	}
	return all
}
