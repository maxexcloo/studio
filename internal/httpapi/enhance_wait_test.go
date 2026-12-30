package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A picture's rewrite never waits on a Radiance text model that can't load or never answers while
// the cloud can write it: Radiance here answers its API and lists the model as open throughout.
func TestEnhanceLeavesARadianceModelThatNeverLoads(t *testing.T) {
	t.Setenv("STUDIO_TEST_CLOUD", "secret")
	wait, limit := radiance.LocalWait, radiance.LoadLimit
	radiance.LocalWait, radiance.LoadLimit = 300*time.Millisecond, 600*time.Millisecond
	t.Cleanup(func() { radiance.LocalWait, radiance.LoadLimit = wait, limit })
	stuck := func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }
	loading := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for r.Context().Err() == nil {
			io.WriteString(w, ": loading model "+radiancefake.ChatModel+"\n\n")
			_ = http.NewResponseController(w).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(20 * time.Millisecond):
			}
		}
	}
	for name, c := range map[string]struct {
		chat   http.HandlerFunc
		listed []string
		// prefer names the Radiance model as the account's text model.
		prefer bool
		want   string
	}{
		"loading for ever":                 {loading, []string{"cloud/writer"}, false, "cloud/writer"},
		"never answering":                  {stuck, []string{"cloud/writer"}, false, "cloud/writer"},
		"chosen, loading for ever":         {loading, []string{"cloud/writer"}, true, "cloud/writer"},
		"beside an uncensored cloud model": {loading, []string{"cloud/other-uncensored", "cloud/writer"}, false, "cloud/other-uncensored"},
	} {
		t.Run(name, func(t *testing.T) {
			fake := radiancefake.New()
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/v1/chat/completions") {
					_, _ = io.Copy(io.Discard, r.Body)
					c.chat(w, r)
					return
				}
				fake.ServeHTTP(w, r)
			}))
			t.Cleanup(upstream.Close)
			var mu sync.Mutex
			var asked []string
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/models" {
					data := []map[string]string{}
					for _, id := range c.listed {
						data = append(data, map[string]string{"id": id})
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
					return
				}
				var body struct{ Model string }
				_ = json.NewDecoder(r.Body).Decode(&body)
				mu.Lock()
				asked = append(asked, body.Model)
				mu.Unlock()
				apitest.ChatReply(w, `{"text":"A tall gum tree at dawn"}`)
			}))
			t.Cleanup(gateway.Close)
			f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
				"chat": {Enabled: true},
				"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
					"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
			}, func(s *plugin.Services) { s.Assistant.Model, s.Models.Text = "cloud/writer", "cloud/writer" })
			apitest.Exec(t, f, "INSERT INTO restricted_models(model) VALUES (?)", radiancefake.ChatModel)
			preferences := `{"preferUncensored":true,"enhance":"improve:enhance"}`
			apitest.Exec(t, f, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
				VALUES (0,'models','cloud/writer','Writer','','{"kind":"chat","uncensoredVersion":"cloud/other-uncensored"}',0,1)`)
			if c.prefer {
				preferences = `{"enhance":"improve:enhance","textModel":"` + radiancefake.ChatModel + `"}`
			}
			apitest.Request(t, f, "PATCH", "/api/preferences", preferences, nil, 200).Body.Close()

			job := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/jobs",
				`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202))
			for deadline := time.Now().Add(6 * time.Second); ; time.Sleep(20 * time.Millisecond) {
				got, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
				if err != nil {
					t.Fatal(err)
				}
				if got.Status == "done" {
					break
				}
				if got.Status == "failed" || time.Now().After(deadline) {
					t.Fatalf("the picture is %s, waiting %q, error %q", got.Status, got.Waiting, got.Error)
				}
			}
			mu.Lock()
			defer mu.Unlock()
			if !slices.Equal(asked, []string{c.want}) {
				t.Errorf("the cloud was asked %v, want %s", asked, c.want)
			}
		})
	}
}

// Without a cloud, a picture waits out its text model's load, says so meanwhile and runs the rewrite.
func TestEnhanceWaitsOutALoadWithoutACloud(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.Cold(time.Second, 20*time.Millisecond))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"textModel":"`+radiancefake.ChatModel+`"}`, nil, 200).Body.Close()
	job := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"improve:enhance"}}`, nil, 202))
	var said []string
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		got, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.Waiting != "" && !slices.Contains(said, got.Waiting) {
			said = append(said, got.Waiting)
		}
		if got.Status == "done" {
			break
		}
		if got.Status == "failed" || time.Now().After(deadline) {
			t.Fatalf("the picture is %s, waiting %q, error %q", got.Status, got.Waiting, got.Error)
		}
	}
	if !slices.ContainsFunc(said, func(why string) bool {
		return strings.HasPrefix(why, "Loading ") && strings.HasSuffix(why, " · 40% Read")
	}) {
		t.Errorf("the picture said %q while its text model loaded", said)
	}
}
