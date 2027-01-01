package httpapi_test

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Speech whose length the person left to the model is sent a ceiling, and made once more without one if it fills
// it, so a runaway is caught and slow speech never cut. A length they set, and music, go as they are.
func TestSpeechThatFillsItsCeilingIsMadeAgain(t *testing.T) {
	t.Parallel()
	const words = "It opens at nine." // 13 letters: 16.5 seconds
	for name, c := range map[string]struct {
		model, request string
		// natural is how long each clip runs unless cut at the length sent.
		natural []float64
		// sent are the lengths asked for, 0 for none.
		sent []float64
		runs float64
	}{
		"ends by itself":           {radiancefake.SpeechModel, `{"prompt":"` + words + `"}`, []float64{3}, []float64{16.5}, 3},
		"runs on once":             {radiancefake.SpeechModel, `{"prompt":"` + words + `"}`, []float64{40, 3}, []float64{16.5, 0}, 3},
		"slow speech":              {radiancefake.SpeechModel, `{"prompt":"` + words + `"}`, []float64{20, 20}, []float64{16.5, 0}, 20},
		"a set length":             {radiancefake.SpeechModel, `{"prompt":"` + words + `","seconds":12}`, []float64{40}, []float64{12}, 12},
		"numbers":                  {radiancefake.SpeechModel, `{"prompt":"1984!"}`, []float64{3}, []float64{12}, 3},
		"a script without spaces":  {radiancefake.SpeechModel, `{"prompt":"今日は、いい天気です。"}`, []float64{3}, []float64{14.5}, 3},
		"past the model's longest": {radiancefake.SpeechModel, `{"prompt":"` + strings.Repeat(words+" ", 5) + `"}`, []float64{41}, []float64{0}, 41},
		"music":                    {radiancefake.MusicModel, `{"prompt":"la la la","instructions":"folk"}`, []float64{60}, []float64{0}, 60},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var mu sync.Mutex
			var sent []float64
			f := apitest.Studio(t, t.TempDir(), speaking(t, func(_ *http.Request, length float64) float64 {
				mu.Lock()
				defer mu.Unlock()
				sent = append(sent, length)
				runs := c.natural[min(len(sent), len(c.natural))-1]
				if length > 0 {
					runs = min(runs, length)
				}
				return runs
			}))
			apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
			events := apitest.Stream(t, f, "")
			apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"audio","model":%q,"request":%s}`, c.model, c.request), nil, 202).Body.Close()
			var done jobs.Job
			if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &done); err != nil || len(done.Results) != 1 {
				t.Fatalf("made %+v: %v", done, err)
			}
			mu.Lock()
			defer mu.Unlock()
			if !slices.Equal(sent, c.sent) {
				t.Errorf("asked for %v seconds, want %v", sent, c.sent)
			}
			item, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
			if err != nil || item.Duration != c.runs {
				t.Errorf("kept a clip of %v seconds, want %v: %v", item.Duration, c.runs, err)
			}
			set := strings.Contains(c.request, "seconds")
			if (item.Settings.Seconds != nil) != set || (done.RequestSummary != nil && done.RequestSummary.Seconds != nil) != set || strings.Contains(string(apitest.RequestOf(t, f, done.ID)["duration"]), "16") {
				t.Errorf("the item records a length of %v, and its job %+v", item.Settings.Seconds, done.RequestSummary)
			}
		})
	}
}

// A job is still cancelled while its speech is being made again.
func TestSpeechBeingMadeAgainIsCancelled(t *testing.T) {
	t.Parallel()
	again, left := make(chan struct{}), make(chan struct{})
	f := apitest.Studio(t, t.TempDir(), speaking(t, func(r *http.Request, length float64) float64 {
		if length == 0 {
			close(again)
			<-r.Context().Done()
			close(left)
		}
		return length
	}))
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"audio","model":%q,"request":{"prompt":"Hello."}}`, radiancefake.SpeechModel), nil, 202))
	<-again
	apitest.Request(t, f, "DELETE", fmt.Sprintf("/api/jobs/%d", job.ID), "", nil, 202).Body.Close()
	<-left
}

// speaking is a fake Radiance whose speech and music run as long as runs says of a request and the length it asks for.
func speaking(t *testing.T, runs func(r *http.Request, length float64) float64) string {
	t.Helper()
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/audio/speech" {
			fake.ServeHTTP(w, r)
			return
		}
		body, _ := io.ReadAll(r.Body)
		var in struct{ Duration float64 }
		_ = json.Unmarshal(body, &in)
		const rate = 8000
		size := uint32(runs(r, in.Duration) * rate * 2)
		head := []byte("RIFF\x00\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00")
		binary.LittleEndian.PutUint32(head[4:], 36+size)
		head = binary.LittleEndian.AppendUint32(head, rate)
		head = binary.LittleEndian.AppendUint32(head, rate*2)
		head = append(head, "\x02\x00\x10\x00data"...)
		_, _ = w.Write(append(binary.LittleEndian.AppendUint32(head, size), make([]byte, size)...))
	}))
	t.Cleanup(upstream.Close)
	return upstream.URL
}
