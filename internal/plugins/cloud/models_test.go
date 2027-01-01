package cloud

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestGatewayModelsServeTheKeptListWhileRefreshing(t *testing.T) {
	served := make(chan string, 1)
	served <- "grok-imagine-image"
	gate := make(chan struct{})
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := <-served
		if id != "grok-imagine-image" {
			<-gate
		}
		fmt.Fprintf(w, `{"data":[{"id":%q}]}`, id)
	}))
	defer gateway.Close()
	client, err := remote.New(gateway.URL, "key", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	m := &gatewayModels{client: client}
	ctx := t.Context()
	list := func() string {
		t.Helper()
		models, err := m.list(ctx)
		if err != nil {
			t.Fatal(err)
		}
		ids := []string{}
		for _, model := range models {
			ids = append(ids, model.ID)
		}
		return fmt.Sprint(ids)
	}
	if got := list(); got != "[grok-imagine-image]" {
		t.Fatalf("first list: %s", got)
	}
	// A list a minute old comes back at once while the gateway is still answering its refresh.
	m.mu.Lock()
	m.at = m.at.Add(-time.Minute)
	m.mu.Unlock()
	served <- "grok-imagine-video"
	if got := list(); got != "[grok-imagine-image]" {
		t.Fatalf("stale list: %s", got)
	}
	close(gate)
	for deadline := time.Now().Add(5 * time.Second); list() != "[grok-imagine-video]"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the refreshed list never arrived")
		}
	}
}

// Chat lists the gateway's cloud/ aliases that write only text, with the images they read and their
// context, and none of the providers' models behind them. An alias stating no output modalities is
// listed, since the gateway lists Studio only chat models.
func TestChatModelsAreTheGatewaysTextAliases(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
			{"id":"cloud/sighted","context_length":131072,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
			{"id":"cloud/plain"},{"id":"cloud/image"},
			{"id":"cloud/painter","architecture":{"output_modalities":["image","text"]}},
			{"id":"openai/gpt-4.1"},{"id":"opencode-zen/kimi-k3","architecture":{"output_modalities":["text"]}},
			{"id":"local/qwen"}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	models, err := cloud.Models(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, m := range models {
		got = append(got, fmt.Sprint(m.ID, " ", m.Capabilities.ImageInput, " ", m.MaxModelLen))
	}
	want := "[cloud/image false 0 cloud/plain false 0 cloud/sighted true 131072]"
	if fmt.Sprint(got) != want {
		t.Fatalf("models: %v", got)
	}
}

// Similar and Taste share one model, so only one that embeds both text and images is offered, and
// only to administrators.
func TestEmbeddingModelsReadTextAndImages(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
			{"id":"cloud/both-embed","architecture":{"input_modalities":["text","image"],"output_modalities":["embeddings"]}},
			{"id":"cloud/words-embed","architecture":{"input_modalities":["text"],"output_modalities":["embeddings"]}},
			{"id":"cloud/chatty","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
			{"id":"provider/both-embed","architecture":{"input_modalities":["text","image"],"output_modalities":["embeddings"]}},
			{"id":"cloud/plain"}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	shared, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	c := &cloud{embedders: shared.Embedders}
	for role, want := range map[string]string{
		accounts.Administrator: `{"data":[{"id":"cloud/both-embed","name":"Both Embed"}]}`,
		"user":                 "Administrator access required",
	} {
		w := httptest.NewRecorder()
		plugin.Handle(c.embeddingModels).Serve(w, httptest.NewRequest("GET", "/", nil), accounts.Account{Role: role})
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: %s", role, w.Body)
		}
	}
	models, err := shared.Models(t.Context())
	if err != nil || len(models) != 2 {
		t.Fatalf("an embedding model was offered for chat: %+v %v", models, err)
	}
}

func TestDynamicMediaModelsAndRestrictedEnforcement(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
			{"id":"grok-imagine-image-2.0"},
			{"id":"gpt-image-1"},
			{"id":"custom-painter","architecture":{"output_modalities":["image"]}},
			{"id":"sora-2"},
			{"id":"gpt-4o","architecture":{"output_modalities":["text"]}}
		]}`)
	}))
	defer gateway.Close()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(t.Context(), "CREATE TABLE IF NOT EXISTS library_items(owner_id INTEGER, kind TEXT, id TEXT, data TEXT, reviewed_at INTEGER)"); err != nil {
			return err
		}
		_, err := tx.ExecContext(t.Context(), "INSERT INTO restricted_models(model) VALUES (?)", "gpt-image-1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STUDIO_TEST_CLOUD_KEY", "key")
	part, err := (Plugin{}).Configure(plugin.Services{Store: db}, map[string]any{
		"url":         gateway.URL,
		"api-key-env": "STUDIO_TEST_CLOUD_KEY",
	})
	if err != nil {
		t.Fatal(err)
	}
	// GenerationModels returns both Grok and dynamic OpenAI-compatible image/video models, excluding chat models.
	ids, err := part.Cloud.GenerationModels(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(ids); got != "[grok-imagine-image-2.0 gpt-image-1 custom-painter sora-2]" {
		t.Fatalf("GenerationModels = %s", got)
	}
	// Dynamic families and capabilities are populated.
	caps, ok := part.Cloud.Generation("gpt-image-1")
	if !ok || caps.Kind != "image" || !caps.Edit {
		t.Fatalf("gpt-image-1 caps = %+v %v", caps, ok)
	}
	if fam := modelnames.CloudFamilyOf("gpt-image-1"); fam != "gpt-image" {
		t.Fatalf("CloudFamilyOf(gpt-image-1) = %q", fam)
	}
	if fam := modelnames.CloudFamilyOf("grok-imagine-image-2.0"); fam != "grok-imagine" {
		t.Fatalf("CloudFamilyOf(grok) = %q", fam)
	}
	// Restricted models are hidden from GET /models and refused by Authorize when uncensoredModels is false.
	censored := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true, "uncensoredModels": false}}}
	uncensored := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true, "uncensoredModels": true}}}
	var modelsHandler func(http.ResponseWriter, *http.Request, accounts.Account)
	for _, r := range part.Routes {
		if r.Path == "/models" {
			modelsHandler = r.Handler.Serve
		}
	}
	w := httptest.NewRecorder()
	modelsHandler(w, httptest.NewRequest("GET", "/models", nil), censored)
	var reply struct{ Data []generationModel }
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
		t.Fatal(err)
	}
	for _, m := range reply.Data {
		if m.ID == "gpt-image-1" {
			t.Fatal("restricted cloud model leaked to censored account")
		}
	}
	if len(reply.Data) != 3 {
		t.Fatalf("censored account got %d models, want 3: %+v", len(reply.Data), reply.Data)
	}
	if err := part.Jobs["image"].(provider).Authorize(t.Context(), censored, "gpt-image-1"); !errors.Is(err, accounts.ErrModelAccess) {
		t.Fatalf("censored Authorize(gpt-image-1) = %v, want ErrModelAccess", err)
	}
	if err := part.Jobs["image"].(provider).Authorize(t.Context(), uncensored, "gpt-image-1"); err != nil {
		t.Fatalf("uncensored Authorize(gpt-image-1) = %v", err)
	}
	if err := part.Jobs["video"].(provider).Authorize(t.Context(), censored, "sora-2"); err != nil {
		t.Fatalf("Authorize(sora-2) = %v", err)
	}
}

func TestGenericChatGatewayWithoutCloudPrefix(t *testing.T) {
	var seenModel string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[
				{"id":"gpt-4o","context_length":128000,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
				{"id":"dall-e-3"},
				{"id":"clip-embed","architecture":{"input_modalities":["text","image"],"output_modalities":["embeddings"]}}
			]}`)
		case "/v1/chat/completions":
			var req struct{ Model string }
			_ = json.NewDecoder(r.Body).Decode(&req)
			seenModel = req.Model
			fmt.Fprint(w, `{"choices":[{"message":{"content":"hello"}}]}`)
		}
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_GENERIC_KEY", "key")
	shared, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_GENERIC_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	// ResolveModel strips Studio's cloud/ prefix even on a cold cache before Models() is called.
	if got := shared.Gateway.ResolveModel("cloud/clip-embed"); got != "clip-embed" {
		t.Fatalf("cold ResolveModel(cloud/clip-embed) = %q, want clip-embed", got)
	}
	models, err := shared.Models(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 1 || models[0].ID != "cloud/gpt-4o" {
		t.Fatalf("generic chat models = %+v, want [cloud/gpt-4o]", models)
	}
	embedders, err := shared.Embedders(t.Context())
	if err != nil || len(embedders) != 1 || embedders[0].ID != "cloud/clip-embed" {
		t.Fatalf("generic embedders = %+v, %v", embedders, err)
	}
	if got := shared.Gateway.ResolveModel("cloud/clip-embed"); got != "clip-embed" {
		t.Fatalf("ResolveModel(cloud/clip-embed) = %q, want clip-embed", got)
	}
	// Calling Chat strips Studio's cloud/ prefix when the upstream gateway listed gpt-4o directly.
	reply, err := shared.Chat(t.Context(), "cloud/gpt-4o", nil)
	if err != nil || reply != "hello" || seenModel != "gpt-4o" {
		t.Fatalf("Chat reply=%q seenModel=%q err=%v", reply, seenModel, err)
	}
}

func TestGatewayMetricsRefusesCrossHostRedirect(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Metrics-Key") != "" {
			t.Error("metrics token leaked across redirect to another host")
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer other.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/metrics", http.StatusFound)
	}))
	defer origin.Close()
	t.Setenv("STUDIO_TEST_METRICS_TOKEN", "secret-metrics-token")
	m, err := chatGateway{
		MetricsURL:      origin.URL + "/metrics",
		MetricsTokenEnv: "STUDIO_TEST_METRICS_TOKEN",
		MetricsHeader:   "X-Metrics-Key",
	}.metrics()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.fetch(t.Context()); err == nil {
		t.Fatal("expected cross-host redirect to be refused")
	}
}

func TestChatOnlyCloudModeWithoutMediaURL(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[
				{"id":"gpt-4o","context_length":128000,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
				{"id":"clip-embed","architecture":{"input_modalities":["text","image"],"output_modalities":["embeddings"]}}
			]}`)
		case "/v1/chat/completions":
			fmt.Fprint(w, `{"choices":[{"message":{"content":"chat-only ok"}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()

	// Neither url nor chat.url fails cleanly.
	if _, err := (Plugin{}).Configure(plugin.Services{}, map[string]any{}); err == nil {
		t.Fatal("expected Configure without url or chat.url to fail")
	}

	// Chat-only mode needs only chat.url and its key, without url or STUDIO_CLOUD_API_KEY.
	t.Setenv("STUDIO_CLOUD_API_KEY", "")
	t.Setenv("STUDIO_TEST_CHAT_ONLY_KEY", "chat-secret")
	part, err := (Plugin{}).Configure(plugin.Services{}, map[string]any{
		"chat": map[string]any{
			"url":         gateway.URL,
			"api-key-env": "STUDIO_TEST_CHAT_ONLY_KEY",
		},
	})
	if err != nil {
		t.Fatalf("chat-only Configure failed: %v", err)
	}
	if len(part.Jobs) != 0 {
		t.Fatalf("chat-only mode registered media jobs: %v", part.Jobs)
	}
	if len(part.Connections) != 1 || part.Connections[0].Uses != "Text & Embedding Gateway" {
		t.Fatalf("chat-only connections = %+v, want only Text & Embedding Gateway", part.Connections)
	}
	if err := part.Connections[0].Health(t.Context()); err != nil {
		t.Fatalf("chat-only health check failed: %v", err)
	}
	if part.Cloud.GenerationModels != nil || part.Cloud.Generation != nil {
		t.Fatal("chat-only mode should leave media Generation hooks nil")
	}
	models, err := part.Cloud.Models(t.Context())
	if err != nil || len(models) != 1 || models[0].ID != "cloud/gpt-4o" {
		t.Fatalf("chat-only models = %+v %v", models, err)
	}
	reply, err := part.Cloud.Chat(t.Context(), "cloud/gpt-4o", nil)
	if err != nil || reply != "chat-only ok" {
		t.Fatalf("chat-only Chat = %q %v", reply, err)
	}
	// GET /models returns an empty list rather than panicking when no media gateway is configured.
	var modelsHandler func(http.ResponseWriter, *http.Request, accounts.Account)
	for _, r := range part.Routes {
		if r.Path == "/models" {
			modelsHandler = r.Handler.Serve
		}
	}
	w := httptest.NewRecorder()
	modelsHandler(w, httptest.NewRequest("GET", "/models", nil), accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true}}})
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"data":[]}` {
		t.Fatalf("chat-only GET /models = %d %s, want 200 {\"data\":[]}", w.Code, w.Body.String())
	}
}

// A caller that leaves before the gateway's first list comes costs nobody else the cloud: the read
// goes on, one for everyone, and a caller gives up on a slow one while the next still finds it.
func TestTheFirstListOutlivesTheCallerThatAskedForIt(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		var reads atomic.Int32
		gate := make(chan struct{})
		gateway := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reads.Add(1)
			<-gate
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"}]}`)
		}))
		client, err := remote.New(inMemory, "key", time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		m := &gatewayModels{client: client.Via(gateway.Client().Transport)}
		gone, leave := context.WithCancel(t.Context())
		time.AfterFunc(50*time.Millisecond, leave)
		if _, err := m.list(gone); !errors.Is(err, context.Canceled) {
			t.Fatalf("a closed page's list: %v", err)
		}
		start := time.Now()
		_, err = m.list(t.Context())
		if waited := time.Since(start); waited != listWait {
			t.Errorf("a caller gave up after %s, want %s", waited, listWait)
		}
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("a slow list: %v", err)
		}
		time.AfterFunc(50*time.Millisecond, func() { close(gate) })
		if models, err := m.list(t.Context()); err != nil || len(models) != 1 || reads.Load() != 1 {
			t.Fatalf("the next caller got %v after %d reads: %v", models, reads.Load(), err)
		}
	})
}
