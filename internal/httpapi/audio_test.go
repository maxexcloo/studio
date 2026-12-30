package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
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
	job := func(fields string, status int) jobs.Job {
		body := fmt.Sprintf(`{"kind":"audio","model":%q,"request":%s}`, radiancefake.MusicModel, fields)
		return apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, status))
	}
	job(`{"prompt":"la la la"}`, 400)
	job(`{"prompt":"la la la","instructions":"folk","seconds":400}`, 400)
	events := apitest.Stream(t, f, "")
	queued := job(`{"prompt":"la la la","instructions":"folk","seconds":30}`, 202)
	done := apitest.EventOf(t, events, "job.done")
	var result jobs.Job
	if err := json.Unmarshal(done.Data, &result); err != nil || result.ID != queued.ID || len(result.Results) != 1 {
		t.Fatalf("the song wasn't saved: %s", done.Data)
	}
	if s := result.RequestSummary; s == nil || s.Seconds == nil || *s.Seconds != "30" {
		t.Fatalf("the song's summary left out its duration: %+v", s)
	}
	m := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", result.Results[0].ID), "", nil, 200))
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

func TestSpeechClonesTheVoicesOfItsReferences(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := apitest.Studio(t, t.TempDir(), url)
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	clip := func(account int64, kind, marker, prompt string) int64 {
		t.Helper()
		item, err := f.Files.Ingest(t.Context(), marker, media.Input{Record: items.Media{AccountID: account, Kind: kind, MIME: kind + "/mpeg",
			Width: 32, Height: 18, Duration: 1, Prompt: prompt}, Body: io.NopCloser(strings.NewReader(marker + " fixture soundtrack"))})
		if err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	made, uploaded, picture := clip(1, "audio", "made", "Words Studio spoke."), clip(1, "audio", "uploaded", ""), clip(1, "video", "clip", "x")
	other, err := f.DB.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	theirs := clip(other.ID, "audio", "theirs", "Not yours.")
	post := func(model, references string, status int) jobs.Job {
		t.Helper()
		return apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":"audio","model":%q,"request":{"prompt":"New words.","instructions":"warm","references":[%s]}}`, model, references), nil, status))
	}
	ref := func(id int64, text string) string { return fmt.Sprintf(`{"id":%d,"text":%q}`, id, text) }
	// A clip needs its transcript, on a model that takes it, in the account that owns it.
	post(radiancefake.SpeechModel, ref(uploaded, ""), 400)
	post(radiancefake.SpeechModel, strings.Join([]string{ref(made, ""), ref(made, ""), ref(made, "")}, ","), 400)
	post(radiancefake.SpeechModel, ref(picture, "x"), 400)
	post(radiancefake.SpeechModel, ref(theirs, "x"), 400)
	post(radiancefake.SpeechModel, fmt.Sprintf(`{"id":%d,"role":"song","text":"x"}`, made), 400)
	post(radiancefake.MusicModel, ref(made, ""), 400)

	events := apitest.Stream(t, f, "")
	finish := func(id int64) items.Media {
		t.Helper()
		apitest.Until(t, events, func(ev apitest.Event) bool {
			if ev.Kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.Data)
			}
			return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, id))
		})
		done, err := f.DB.Jobs.Job(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		result, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	url64 := func(marker string) string {
		return "data:audio/mpeg;base64," + base64.StdEncoding.EncodeToString([]byte(marker+" fixture soundtrack"))
	}
	// Audio Studio made has its own words, and an upload those written for it.
	want := []provenance.Spoken{{Audio: url64("made"), Text: "Words Studio spoke."}, {Audio: url64("uploaded"), Text: "What it says."}}
	kept := []provenance.Reference{{ID: made, Role: "reference", Text: "Words Studio spoke."}, {ID: uploaded, Role: "reference", Text: "What it says."}}
	check := func(result items.Media) {
		t.Helper()
		sent, _ := rec.sent("/v1/audio/speech")
		if got := provenance.SpokenOf(sent); !slices.Equal(got, want) {
			t.Fatalf("Radiance was sent %+v, want %+v", got, want)
		}
		if !slices.Equal(result.Settings.References, kept) {
			t.Fatalf("the result should keep its voices and their words: %+v", result.Settings.References)
		}
	}
	job := post(radiancefake.SpeechModel, ref(made, "")+","+ref(uploaded, " What it says. "), 202)
	result := finish(job.ID)
	check(result)
	// Edit in Composer reads them back, and the queue keeps no clip in the job's request.
	settings := apitest.ReadJSON[struct{ Settings provenance.Settings }](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d/settings", job.ID), "", nil, 200)).Settings
	if !slices.Equal(settings.References, kept) {
		t.Fatalf("the job's settings: %+v", settings.References)
	}
	if request := string(apitest.RequestOf(t, f, job.ID)["references"]); strings.Contains(request, "base64") {
		t.Fatalf("the job's request holds its clips: %s", request)
	}
	// Run again, the item clones the same voices.
	a, err := f.DB.Accounts.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	again, _, err := f.Queue.Recreate(t.Context(), a, []int64{result.ID}, jobrequest.Reuse{})
	if err != nil {
		t.Fatal(err)
	}
	check(finish(again[0].ID))
}
