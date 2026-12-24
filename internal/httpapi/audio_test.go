package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestSpeechListsItsLibraryVoices(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	voices := apitest.ReadJSON[struct{ Voices []string }](t, apitest.Request(t, f, "GET", "/api/audio/voices?model="+radiancefake.SpeechModel, "", nil, 200))
	if !slices.Equal(voices.Voices, radiancefake.Voices) {
		t.Fatalf("voices: %v", voices.Voices)
	}
}

func TestAudioModelsTakeTheirCardsDisplayName(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	models := apitest.ReadJSON[struct{ Data []struct{ ID, Name string } }](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
	if i := slices.IndexFunc(models.Data, func(m struct{ ID, Name string }) bool { return m.ID == radiancefake.MusicModel }); i < 0 || models.Data[i].Name != "Fixture Music3" {
		t.Fatalf("models: %+v", models.Data)
	}
}

func TestMusicNeedsItsStyleAndSavesTheSong(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	job := func(fields string, status int) store.Job {
		body := fmt.Sprintf(`{"kind":"audio","model":%q,"request":%s}`, radiancefake.MusicModel, fields)
		return apitest.ReadJSON[store.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, status))
	}
	job(`{"prompt":"la la la"}`, 400)
	job(`{"prompt":"la la la","instructions":"folk","seconds":400}`, 400)
	events := apitest.Stream(t, f, "")
	queued := job(`{"prompt":"la la la","instructions":"folk","seconds":30}`, 202)
	done := apitest.EventOf(t, events, "job.done")
	var result store.Job
	if err := json.Unmarshal(done.Data, &result); err != nil || result.ID != queued.ID || len(result.Results) != 1 {
		t.Fatalf("the song wasn't saved: %s", done.Data)
	}
	if s := result.RequestSummary; s == nil || s.Seconds == nil || *s.Seconds != "30" {
		t.Fatalf("the song's summary left out its duration: %+v", s)
	}
	m := apitest.ReadJSON[store.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", result.Results[0].ID), "", nil, 200))
	if m.Kind != "audio" || m.Prompt != "la la la" || m.Settings.Instructions != "folk" || m.Settings.Seconds == nil || *m.Settings.Seconds != 30 || m.Duration != 1 {
		t.Fatalf("unexpected song: %+v", m)
	}
	res := apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/waveform", m.ID), "", nil, 200)
	if cache := res.Header.Get("Cache-Control"); cache != "private, max-age=31536000, immutable" {
		t.Fatalf("the waveform's cache: %q", cache)
	}
	wave := apitest.ReadJSON[media.Waveform](t, res)
	if len(wave.Peaks) != 400 || wave.Cover || slices.Max(wave.Peaks) != 100 {
		t.Fatalf("unexpected waveform: %+v", wave)
	}
}

// Radiance restarted lists a cold model without capabilities until it opens, and a request is what
// opens it, so the check reads the card Radiance last listed.
func TestColdAudioModelTakesWorkAfterRadianceRestarts(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var restarted atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" && restarted.Load() {
			io.WriteString(w, fmt.Sprintf(`{"object":"list","data":[{"id":%q,"state":"cold"}]}`, radiancefake.MusicModel))
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	restarted.Store(true)
	body := fmt.Sprintf(`{"kind":"audio","model":%q,"request":{"prompt":"la la la","instructions":"folk"}}`, radiancefake.MusicModel)
	check := apitest.ReadJSON[struct{ Problems []struct{ Message string } }](t, apitest.Request(t, f, "POST", "/api/jobs/check", body, nil, 200))
	if len(check.Problems) != 0 {
		t.Fatalf("a cold music model was refused: %+v", check.Problems)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
	apitest.EventOf(t, events, "job.done")
}
