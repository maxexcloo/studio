package benchmark

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// MediaBench times a model after a warm-up, reads its load and memory from Radiance and has the
// vision model score what it made, or scores nothing without one.
func TestMediaBenchMeasuresAndScores(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var made atomic.Int64
	mux := http.NewServeMux()
	mux.Handle("/", fake)
	mux.HandleFunc("GET /admin/fleet", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"models":[{"id":%q,"state":"resident","tp":2,"load_seconds":6.5,"charge_bytes_per_card":16106127360},{"id":%q,"state":"resident"}]}`,
			radiancefake.ImageModel, radiancefake.VideoModel)
	})
	count := func(w http.ResponseWriter, r *http.Request) {
		made.Add(1)
		fake.ServeHTTP(w, r)
	}
	mux.HandleFunc("POST /v1/images/generations", count)
	mux.HandleFunc("POST /v1/videos", count)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	db := database(t)
	runner := NewRunner(t.Context(), db, radiance.New(server.URL, "key"), server.URL, "key", nil)
	measure := func(model string, quick bool) statistics.Benchmark {
		t.Helper()
		made.Store(0)
		if err := runner.Start(Run{Suite: statistics.SuiteMediaBench, Model: model, Quick: quick}, "max"); err != nil {
			t.Fatal(err)
		}
		runner.Wait()
		results, err := db.Statistics.Benchmarks(t.Context(), statistics.SuiteMediaBench, model)
		if run := status(t, runner).Runs[0]; err != nil || run.Status != "done" || len(results) == 0 {
			t.Fatalf("run %+v, results %+v, %v", run, results, err)
		}
		return results[0]
	}

	plain := measure(radiancefake.ImageModel, true)
	if plain.Score != nil || len(plain.Tasks) != 0 || *plain.Metrics.Seconds <= 0 || plain.Metrics.PerSecond != nil || *plain.Metrics.LoadSeconds != 6.5 ||
		*plain.Metrics.VRAMGiB != 15 || plain.Setup != "64×48 · 2 Cards" || made.Load() != 2 {
		t.Fatalf("quick, without a vision model: %+v, made %d", plain, made.Load())
	}

	runner.Vision = func() string { return radiancefake.ChatModel }
	image := measure(radiancefake.ImageModel, false)
	if image.Score == nil || *image.Score != 7.25 || len(image.Tasks) != 4 || image.Tasks["Prompt Match"] != 9 || made.Load() != int64(1+len(imagePrompts)) {
		t.Fatalf("image: %+v, made %d", image, made.Load())
	}
	video := measure(radiancefake.VideoModel, true)
	if video.Score == nil || *video.Score != 7 || video.Tasks["Consistency"] != 6 || *video.Metrics.PerSecond != *video.Metrics.Seconds || video.Metrics.VRAMGiB != nil {
		t.Fatalf("video: %+v", video)
	}

	// A vision model that fails costs the score alone.
	runner.Vision = func() string { return "missing" }
	if failed := measure(radiancefake.ImageModel, true); failed.Score != nil || failed.Metrics.Seconds == nil {
		t.Fatalf("with the vision model failing: %+v", failed)
	}
	if items, err := db.Statistics.Benchmarks(t.Context(), "", ""); err != nil || len(items) != 4 {
		t.Fatalf("results %+v, %v", items, err)
	}
}

func TestStoppingMediaBenchStoresNothing(t *testing.T) {
	t.Parallel()
	started := make(chan struct{})
	mux := http.NewServeMux()
	mux.Handle("/", radiancefake.New())
	mux.HandleFunc("POST /v1/images/generations", func(_ http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(started)
		<-r.Context().Done()
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	db := database(t)
	runner := NewRunner(t.Context(), db, radiance.New(server.URL, "key"), server.URL, "key", nil)
	if err := runner.Start(Run{Suite: statistics.SuiteMediaBench, Model: radiancefake.ImageModel}, "max"); err != nil {
		t.Fatal(err)
	}
	<-started
	runner.Stop()
	runner.Wait()
	results, err := db.Statistics.Benchmarks(t.Context(), "", "")
	if status := status(t, runner).Runs[0].Status; status != "stopped" || len(results) != 0 || err != nil {
		t.Fatalf("status %s, results %+v, %v", status, results, err)
	}
}

// Stills shows a clip as three frames and an image as one.
func TestStills(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(radiancefake.New())
	t.Cleanup(server.Close)
	runner := NewRunner(t.Context(), database(t), radiance.New(server.URL, "key"), server.URL, "key", nil)
	var counts []int
	for _, model := range []radiance.Model{{ID: radiancefake.ImageModel}, {ID: radiancefake.VideoModel}} {
		model.Capabilities.Video = model.ID == radiancefake.VideoModel
		made, err := runner.make(t.Context(), model, model.ID, warmUpPrompt, json.RawMessage("1"))
		if err != nil {
			t.Fatal(err)
		}
		images, err := stills(t.Context(), model.Capabilities.Video, made)
		if err != nil {
			t.Fatal(err)
		}
		counts = append(counts, len(images))
		if model.Capabilities.Video {
			made.length = 0
			withoutLength, err := stills(t.Context(), true, made)
			if err != nil {
				t.Fatal(err)
			}
			counts = append(counts, len(withoutLength))
		}
	}
	if !slices.Equal(counts, []int{1, 3, 3}) {
		t.Fatalf("stills %v", counts)
	}
}
