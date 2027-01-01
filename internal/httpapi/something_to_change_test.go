package httpapi_test

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	settingsstore "github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/updater"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// asked is a request with work to do: its address, or the route's own where empty, and its body.
type asked struct{ path, body string }

// changesNothing are the administrators' routes that aren't a GET and yet change nothing here, with why.
// Every other must change something when it is served, so that a refusal after the work shows.
var changesNothing = map[string]string{
	"POST /api/admin/radiance/test":           "asks a Radiance how it is, which a refusal must not",
	"POST /api/admin/services/{service}/stop": "nothing runs once Studio's own work has ended: TestOnlyAdministratorsStopAService stops a job",
	"POST /api/library/fill/loras/{id...}":    "answers a LoRA filled in from its file, unsaved, which a refusal must not read",
	"POST /api/plugins/civitai/updates/check": "checks in the background, which has ended here",
}

// somethingToChange is a Studio with every part a route needs, so none is left out, whose administrators'
// routes each have something to change.
type somethingToChange struct {
	apitest.Fixture
	// single is the same Studio for the one person on this computer, and ada its administrator.
	single apitest.Fixture
	ada    accounts.Account
	asks   map[string]asked
	agent  *agent.Client
	// outside counts what reached Radiance, studio-agent, Civitai or the release server, sent those that
	// weren't a GET, and restarts the times Studio was to restart.
	outside, sent, restarts atomic.Int64
	benchmarks              *benchmark.Runner
	updates                 *updater.Updater
}

// state is what a request may have changed.
type state struct {
	rows, sent, restarts int64
	// held is the queue's paused models, the benchmark runs and the update, which Studio keeps in memory.
	held string
}

func (s *somethingToChange) state(t *testing.T) (now state) {
	t.Helper()
	if err := s.DB.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT total_changes()").Scan(&now.rows)
	}); err != nil {
		t.Fatal(err)
	}
	now.sent, now.restarts = s.sent.Load(), s.restarts.Load()
	var runs []string
	for _, run := range benchmarkRuns(t, s.DB) {
		runs = append(runs, run.Status)
	}
	now.held = fmt.Sprint(s.Queue.Paused(), runs, s.updates.Status().State)
	return now
}

func benchmarkRuns(t *testing.T, db *store.Store) []statistics.BenchmarkRun {
	t.Helper()
	runs, err := db.Statistics.BenchmarkRuns(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return runs
}

// ask fills in the fleet file's version, which each change to it moves on.
func (s *somethingToChange) ask(t *testing.T, route string) (path, body string) {
	t.Helper()
	ask := s.asks[route]
	if strings.Contains(ask.path+ask.body, "{version}") {
		fleet, err := s.agent.Fleet(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		ask.path, ask.body = strings.ReplaceAll(ask.path, "{version}", fleet.Version), strings.ReplaceAll(ask.body, "{version}", fleet.Version)
	}
	return ask.path, ask.body
}

func newSomethingToChange(t *testing.T) *somethingToChange {
	t.Helper()
	ctx := t.Context()
	s := &somethingToChange{}
	counted := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			s.outside.Add(1)
			if r.Method != http.MethodGet {
				s.sent.Add(1)
			}
			next.ServeHTTP(w, r)
		})
	}

	// studio-agent keeps real files in folders of the test's own. Its downloads fail on this computer.
	models, elsewhere, loras := t.TempDir(), t.TempDir(), t.TempDir()
	fleet := "models:\n  leaves:\n    model: " + models + "/leaves.rad\n  moves:\n    model: " + models + "/moves.rad\n"
	header := `{"__metadata__":{"modelspec.title":"Harbour"}}`
	weights := string(binary.LittleEndian.AppendUint64(nil, uint64(len(header)))) + header
	for name, text := range map[string]string{models + "/radiance.yaml": fleet, models + "/leaves.rad": "a", models + "/moves.rad": "b", models + "/joins.rad": "c",
		loras + "/harbour.safetensors": weights, loras + "/goes.safetensors": weights, loras + "/renamed.safetensors": weights} {
		if err := os.WriteFile(name, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	const nowhere = "https://127.0.0.1:1/"
	beside, stop := context.WithCancel(context.Background())
	server, err := agent.New(beside, agent.Config{Key: "fixture-key", Directories: map[string][]string{"loras": {loras}, "models": {models, elsewhere}}, Fleet: models + "/radiance.yaml"})
	if err != nil {
		t.Fatal(err)
	}
	files := httptest.NewServer(counted(server.Handler()))
	t.Cleanup(func() { stop(); server.Wait(); files.Close() })
	s.agent = agent.NewClient(files.URL, "fixture-key")

	fake := radiancefake.New()
	f, _ := everyToolOn(t, counted(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var version int64
		if _, err := fmt.Sscanf(r.URL.Path, "/model-versions/%d", &version); err != nil {
			fake.ServeHTTP(w, r)
			return
		}
		fmt.Fprintf(w, `{"id":%d,"modelId":42,"name":"v%[1]d","model":{"name":"Civitai %[1]d","type":"LORA","nsfw":false},"files":[
			{"id":1,"name":"civitai-%[1]d.safetensors","type":"Model","primary":true,"downloadUrl":"%[2]scivitai-%[1]d.safetensors"}]}`, version, nowhere)
	})), func(services *plugin.Services) { services.Agent = s.agent })
	s.single = f

	// A release to update to, whose files aren't there.
	releases := httptest.NewServer(counted(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/latest" {
			http.NotFound(w, r)
			return
		}
		asset, _ := updater.AssetNameFor("", "linux", "amd64")
		s.sent.Add(1)
		fmt.Fprintf(w, `{"tag_name":"v2026.2.2.2","assets":[{"name":%q,"browser_download_url":"http://%[2]s/studio"},{"name":"SHA256SUMS","browser_download_url":"http://%[2]s/sums"}]}`, asset, r.Host)
	})))
	t.Cleanup(releases.Close)
	s.updates = updater.New(updater.Options{ExecutablePath: filepath.Join(t.TempDir(), "studio"), Version: "2026.1.1.1", ReleaseURL: releases.URL + "/latest", GOOS: "linux", GOARCH: "amd64"})
	if _, err := s.updates.Check(ctx); err != nil {
		t.Fatal(err)
	}
	// One benchmark runs until it is stopped and another waits behind it.
	bench := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/run" {
			_, _ = io.Copy(io.Discard, r.Body)
			<-r.Context().Done()
		}
	}))
	s.benchmarks = benchmark.NewRunner(ctx, f.DB, nil, "http://127.0.0.1:1", "", map[statistics.Suite]string{statistics.SuiteBetterBench: bench.URL})
	t.Cleanup(func() { bench.CloseClientConnections(); bench.Close() })
	for range 2 {
		if err := s.benchmarks.Start(benchmark.Run{Suite: statistics.SuiteBetterBench, Model: radiancefake.ChatModel}, "Ada"); err != nil {
			t.Fatal(err)
		}
	}
	for deadline := time.Now().Add(5 * time.Second); benchmarkRuns(t, f.DB)[1].Status != "running"; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the benchmark never ran")
		}
	}

	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	settings := &appsettings.Settings{File: file, List: config.Settings(nil), Restart: func() { s.restarts.Add(1) }}
	settings.Running = file.Values(settings.List, nil)
	local, err := auth.New(ctx, f.DB, config.Auth{Mode: "local"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	s.Fixture = f.Again(t, func(api *httpapi.API) {
		api.Auth, api.Settings, api.Benchmarks, api.Updater = local, settings, s.benchmarks, s.updates
		api.Gallery = gallery.New(f.DB, f.Files, api.Radiance, upkeep.New(api.Radiance.FleetLoad, upkeep.Window{}, 6000), events.New(), config.Models{Embedding: radiancefake.EmbedModel}, apitest.SwitchesOn, nil)
	})
	s.Client.Jar = nil
	if s.ada, err = auth.CreateAdmin(ctx, f.DB, "ada", "correct horse"); err != nil {
		t.Fatal(err)
	}

	// A model pauses once a job of it fails, which leaves a failed job to clear too.
	f.Queue.SetBreaker(queue.Breaker{After: 1, For: time.Hour})
	stream := apitest.Stream(t, f, "")
	failed := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture:unsupported","enhance":"off"}}`, radiancefake.InpaintModel), nil, 202))
	apitest.EventOf(t, stream, "job.failed")
	for deadline := time.Now().Add(5 * time.Second); len(f.Queue.Paused()) == 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the model never paused")
		}
	}
	// Studio's own work ends here, so whatever changes after it is a request's.
	f.Stop()

	account := func(name string) int64 {
		t.Helper()
		a, err := f.DB.Accounts.SignIn(ctx, name, name, false)
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	leaves, stays := account("leaves"), account("stays")
	// An item goes with an account's gallery, and one of ada's names its model as Radiance no longer does.
	for _, owner := range []int64{stays, s.ada.ID} {
		item, err := f.Files.Ingest(ctx, fmt.Sprint("item-", owner), media.Input{Body: io.NopCloser(strings.NewReader("fixture picture")),
			Record: items.Media{AccountID: owner, Kind: "image", MIME: "image/png", Prompt: "a harbour", Model: "Fixture_Image", Verdict: "neutral", Width: 1, Height: 1}})
		if err != nil {
			t.Fatal(err)
		}
		apitest.Exec(t, f, "INSERT INTO gallery_retries(media_id,task,attempts,due) VALUES (?,'embed',1,1)", item.ID)
	}
	apitest.Exec(t, f, "INSERT INTO account_groups(id,name) VALUES ('goes','Goes'),('stays','Stays')")
	apitest.Exec(t, f, "INSERT INTO service_holds VALUES ('video')")
	apitest.Exec(t, f, "INSERT INTO mcp_servers(id,account_id,name,address,created_at) VALUES ('server',?,'Server','https://127.0.0.1:1',1)", s.ada.ID)
	apitest.Exec(t, f, `INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,'Harbours',1)`, stays)
	for _, id := range []string{"goes", "reviewed", "merged", "merges"} {
		apitest.Exec(t, f, "INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'models',?1,?1,'','{}',0,1)", id)
	}
	// With an address saved, the setup steps don't look for a Radiance on this computer.
	if err := f.DB.Settings.SaveSetting(ctx, s.ada.ID, "radiance.url", files.URL, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.DB.Settings.SaveSetting(ctx, s.ada.ID, settingsstore.PresetsKey, []settingsstore.ChatPreset{{Name: "Goes"}}, nil); err != nil {
		t.Fatal(err)
	}
	result, err := f.DB.Statistics.AddBenchmark(ctx, statistics.BenchmarkDetails{Benchmark: statistics.Benchmark{Suite: statistics.SuiteMediaBench, Model: "painter", Provider: "radiance"}})
	if err != nil {
		t.Fatal(err)
	}
	download, err := s.agent.Start(ctx, agent.Request{URL: nowhere + "cancelled.safetensors", Directory: "loras", Name: "cancelled.safetensors"})
	if err != nil {
		t.Fatal(err)
	}

	joined, _ := json.Marshal(fleet + "  joins:\n    model: " + models + "/joins.rad\n")
	at := func(format string, id any) string { return fmt.Sprintf(format, id) }
	s.asks = map[string]asked{
		"DELETE /admin/radiance/{path...}":                      {"/admin/radiance/v1/videos/none", ""},
		"GET /admin/radiance/{path...}":                         {"/admin/radiance/history", ""},
		"POST /admin/radiance/{path...}":                        {"/admin/radiance/admin/reload", ""},
		"PUT /admin/radiance/{path...}":                         {"/admin/radiance/admin/reload", ""},
		"POST /api/admin/accounts":                              {"", `{"name":"Cleo","subject":"cleo","role":"user","password":"correct horse"}`},
		"DELETE /api/admin/accounts/{id}":                       {at("/api/admin/accounts/%d", leaves), ""},
		"PATCH /api/admin/accounts/{id}":                        {at("/api/admin/accounts/%d", stays), `{"groupId":"stays"}`},
		"DELETE /api/admin/accounts/{id}/gallery":               {at("/api/admin/accounts/%d/gallery", stays), ""},
		"PATCH /api/admin/accounts/{id}/work":                   {at("/api/admin/accounts/%d/work", stays), `{"imageCount":2}`},
		"POST /api/admin/benchmarks":                            {"", `{"suite":"qualitybench","model":"other","score":71.5}`},
		"POST /api/admin/benchmarks/run":                        {"", at(`{"suite":"betterbench","model":%q}`, radiancefake.ChatModel)},
		"DELETE /api/admin/benchmarks/{id}":                     {at("/api/admin/benchmarks/%d", result.ID), ""},
		"PUT /api/admin/default-group":                          {"", `{"groupId":"stays"}`},
		"POST /api/admin/groups":                                {"", `{"name":"New"}`},
		"DELETE /api/admin/groups/{group}":                      {"/api/admin/groups/goes", ""},
		"PUT /api/admin/groups/{group}":                         {"/api/admin/groups/stays", `{"name":"Renamed"}`},
		"POST /api/admin/jobs":                                  {"", at(`{"action":"clear","ids":[%d]}`, failed.ID)},
		"DELETE /api/admin/paused-models":                       {"", at(`{"model":%q}`, radiancefake.InpaintModel)},
		"PUT /api/admin/queue":                                  {"", `{"paused":true}`},
		"PUT /api/admin/queue/dream":                            {"", `{"paused":true}`},
		"POST /api/admin/radiance/test":                         {"", `{"url":"` + files.URL + `"}`},
		"POST /api/admin/services/{service}/pause":              {"/api/admin/services/images/pause", ""},
		"POST /api/admin/services/{service}/resume":             {"/api/admin/services/videos/resume", ""},
		"POST /api/admin/services/{service}/stop":               {"/api/admin/services/images/stop", ""},
		"PUT /api/admin/settings/{key}":                         {"/api/admin/settings/generation.retry-attempts", `{"value":2}`},
		"PUT /api/admin/work":                                   {"", `{"imageCount":2,"videoSeconds":5}`},
		"POST /api/library/checksums":                           {"", `{"directory":"loras","name":"harbour.safetensors"}`},
		"DELETE /api/library/downloads/{id}":                    {"/api/library/downloads/" + download.ID, ""},
		"POST /api/library/files":                               {"", `{"url":"` + nowhere + `added.safetensors","directory":"loras"}`},
		"DELETE /api/library/files/{directory}/{name...}":       {"/api/library/files/loras/goes.safetensors", ""},
		"PATCH /api/library/files/{directory}/{name...}":        {"/api/library/files/loras/renamed.safetensors", `{"name":"new.safetensors"}`},
		"PUT /api/library/files/{directory}/{name...}":          {"/api/library/files/loras/uploaded.safetensors", weights},
		"POST /api/library/fill/loras/{id...}":                  {"/api/library/fill/loras/harbour", ""},
		"PUT /api/library/fleet/config":                         {"", `{"version":"{version}","text":` + string(joined) + `}`},
		"DELETE /api/library/fleet/models/{name}":               {"/api/library/fleet/models/leaves?version={version}", ""},
		"PUT /api/library/fleet/models/{name}":                  {"/api/library/fleet/models/added", `{"version":"{version}","model":"` + models + `/joins.rad"}`},
		"POST /api/library/install":                             {"", `{"link":"` + nowhere + `installed.safetensors","kind":"lora"}`},
		"DELETE /api/library/items/{kind}/{id...}":              {"/api/library/items/models/goes?version=1", ""},
		"PUT /api/library/items/{kind}/{id...}":                 {"/api/library/items/models/new", `{"name":"New","data":{"kind":"image"}}`},
		"DELETE /api/library/loras/activation":                  {"", `{"id":"` + radiancefake.Adapter + `"}`},
		"POST /api/library/loras/activation":                    {"", `{"id":"` + radiancefake.Adapter + `"}`},
		"POST /api/library/merge/{kind}":                        {"/api/library/merge/models", `{"target":{"id":"merged","version":1},"sources":[{"id":"merges","version":1}]}`},
		"POST /api/library/moves":                               {"", `{"name":"moves.rad","to":"` + elsewhere + `"}`},
		"POST /api/library/radiance/models/{name}/{action}":     {"/api/library/radiance/models/fixture-video/load", ""},
		"POST /api/library/reviewed/{kind}/{id...}":             {"/api/library/reviewed/models/reviewed", ""},
		"POST /api/library/templates/restore/{id}":              {"/api/library/templates/restore/improve:tidy", `{"version":1}`},
		"DELETE /api/plugins/chat/presets":                      {"/api/plugins/chat/presets?name=Goes", ""},
		"PUT /api/plugins/chat/presets":                         {"", `{"name":"New"}`},
		"POST /api/plugins/civitai/model-versions/{id}/install": {"/api/plugins/civitai/model-versions/38/install", ""},
		"POST /api/plugins/civitai/runs":                        {"", at(`{"kind":"image","model":%q,"request":{"prompt":"a harbour"},"loras":[{"version":39,"strength":1}]}`, radiancefake.ImageModel)},
		"POST /api/plugins/dream/accounts/{id}/pause":           {at("/api/plugins/dream/accounts/%d/pause", stays), ""},
		"POST /api/plugins/dream/accounts/{id}/resume":          {at("/api/plugins/dream/accounts/%d/resume", stays), ""},
		"PUT /api/plugins/mcp/servers/{id}/shared":              {"/api/plugins/mcp/servers/server/shared", `{"shared":true}`},
		"PATCH /api/plugins/taste/accounts/{id}/profile":        {at("/api/plugins/taste/accounts/%d/profile", stays), `{"likes":{"text":"Harbours"}}`},
		"POST /api/plugins/taste/accounts/{id}/reset":           {at("/api/plugins/taste/accounts/%d/reset", stays), ""},
	}
	return s
}
