package radiance_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestWithTextServerRoutesTextAndMergesModels(t *testing.T) {
	t.Parallel()
	var mediaHits, textHits atomic.Int32
	mediaServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"object":"list","data":[
				{"id":"flux","state":"resident","capabilities":{"image_generation":true}},
				{"id":"old-chat","state":"cold","capabilities":{"chat":true}}
			]}`)
		case "/admin/fleet":
			fmt.Fprint(w, `{"version":"1.0","models":[{"id":"flux","state":"resident"}],"cards":[{"card":0,"free_bytes":1000}]}`)
		default:
			mediaHits.Add(1)
			http.Error(w, "unexpected media server call: "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer mediaServer.Close()

	textServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer text-secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"object":"list","data":[
				{"id":"qwen-text","state":"resident","capabilities":{"chat":true,"image":true,"tools":true}},
				{"id":"nomic-embed","state":"resident","capabilities":{"embedding":true}},
				{"id":"ignored-image","state":"resident","capabilities":{"image_generation":true}}
			]}`)
		case "/admin/fleet":
			fmt.Fprint(w, `{"version":"1.0","models":[{"id":"qwen-text","state":"resident"},{"id":"nomic-embed","state":"resident"}],"cards":[{"card":0,"free_bytes":500},{"card":1,"free_bytes":500}]}`)
		case "/v1/chat/completions":
			textHits.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"from text server\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		case "/v1/chat/completions/input_tokens":
			textHits.Add(1)
			fmt.Fprint(w, `{"input_tokens":42}`)
		case "/v1/embeddings":
			textHits.Add(1)
			fmt.Fprint(w, `{"data":[{"index":0,"embedding":[0.1,0.2]}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer textServer.Close()

	var turnCalled atomic.Bool
	client := radiance.New(mediaServer.URL, "media-secret").WithTextServer(textServer.URL, "text-secret")
	client.Turn = func(_ context.Context, model string) (string, func(), error) {
		turnCalled.Store(true)
		return model, func() {}, nil
	}

	ctx := t.Context()
	if client.TextURL() != textServer.URL {
		t.Fatalf("TextURL = %q, want %q", client.TextURL(), textServer.URL)
	}
	if err := client.ReachText(ctx); err != nil {
		t.Fatalf("ReachText: %v", err)
	}

	// Models merges media models from radiance.url with text/embedding models from radiance.text-url.
	raw, err := client.Models(ctx)
	if err != nil {
		t.Fatalf("Models: %v", err)
	}
	var env struct {
		Data []radiance.Model `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	ids := map[string]radiance.Model{}
	for _, m := range env.Data {
		ids[m.ID] = m
	}
	if len(ids) != 3 || !ids["flux"].Capabilities.Image || !ids["qwen-text"].Capabilities.Chat || !ids["nomic-embed"].Capabilities.Embedding {
		t.Fatalf("merged models = %+v, want flux + qwen-text + nomic-embed", env.Data)
	}
	if _, leaked := ids["old-chat"]; leaked {
		t.Fatalf("pure text model on media server should be omitted when text server is configured")
	}
	if _, leaked := ids["ignored-image"]; leaked {
		t.Fatalf("media model on text server should not be merged")
	}

	// FleetLoad merges models from both fleets while keeping Cards as the media server's GPUs.
	fleet, err := client.FleetLoad(ctx)
	if err != nil {
		t.Fatalf("FleetLoad: %v", err)
	}
	if len(fleet.Cards) != 1 || len(fleet.Models) != 3 {
		t.Fatalf("FleetLoad cards=%d models=%d, want 1 card and 3 models: %+v", len(fleet.Cards), len(fleet.Models), fleet)
	}

	// Ask, See, InputTokens and Embed all route to textServer without invoking Turn.
	reply, err := asking.Ask(ctx, client, "qwen-text", []radiance.ChatMessage{{Role: "user", Content: "hi"}}, nil, nil)
	if err != nil || reply.Content != "from text server" {
		t.Fatalf("Chat = %+v %v", reply, err)
	}
	vision, err := asking.See(ctx, client, "qwen-text", "describe", []string{"data:image/png;base64,AA=="})
	if err != nil || vision != "from text server" {
		t.Fatalf("See = %q %v", vision, err)
	}
	tokens, err := client.InputTokens(ctx, "qwen-text", []radiance.ChatMessage{{Role: "user", Content: "hi"}}, nil)
	if err != nil || tokens != 42 {
		t.Fatalf("InputTokens = %d %v", tokens, err)
	}
	vecs, err := client.Embed(ctx, "nomic-embed", []string{"hello"})
	if err != nil || len(vecs) != 1 || len(vecs[0]) != 2 {
		t.Fatalf("Embed = %v %v", vecs, err)
	}
	if turnCalled.Load() {
		t.Fatal("Turn should not block text requests when a separate text server is configured")
	}
	if mediaHits.Load() != 0 || textHits.Load() != 4 {
		t.Fatalf("mediaHits=%d textHits=%d, want 0 and 4", mediaHits.Load(), textHits.Load())
	}
}

func TestWithTextServerPlainOpenAIServerWithoutFleet(t *testing.T) {
	t.Parallel()
	mediaServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"object":"list","data":[{"id":"flux","state":"resident","capabilities":{"image_generation":true}}]}`)
		case "/admin/fleet":
			fmt.Fprint(w, `{"version":"1.0","models":[{"id":"flux","state":"resident"}],"cards":[{"card":0,"free_bytes":1000}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer mediaServer.Close()

	// Plain llama.cpp / vLLM style server: no /admin/fleet, no state or capabilities on /v1/models.
	plainTextServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"object":"list","data":[
				{"id":"llama-3.3-70b","object":"model","context_length":131072},
				{"id":"bge-embed-large","object":"model"}
			]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer plainTextServer.Close()

	client := radiance.New(mediaServer.URL, "").WithTextServer(plainTextServer.URL, "")
	ctx := t.Context()

	raw, err := client.Models(ctx)
	if err != nil {
		t.Fatalf("Models: %v", err)
	}
	var env struct {
		Data []radiance.Model `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	byID := map[string]radiance.Model{}
	for _, m := range env.Data {
		byID[m.ID] = m
	}
	llm := byID["llama-3.3-70b"]
	if llm.State != "resident" || !llm.Capabilities.Chat || !llm.Capabilities.Tools || llm.MaxModelLen != 131072 {
		t.Fatalf("plain LLM normalised = %+v", llm)
	}
	emb := byID["bge-embed-large"]
	if emb.State != "resident" || !emb.Capabilities.Embedding || emb.Capabilities.Chat {
		t.Fatalf("plain embedder normalised = %+v", emb)
	}

	// FleetLoad tolerates 404 on /admin/fleet and synthesises resident FleetModels from /v1/models.
	fleet, err := client.FleetLoad(ctx)
	if err != nil {
		t.Fatalf("FleetLoad: %v", err)
	}
	if len(fleet.Models) != 3 {
		t.Fatalf("FleetLoad models = %+v, want 3", fleet.Models)
	}
	for _, m := range fleet.Models {
		if m.State != "resident" {
			t.Fatalf("model %s state = %q, want resident", m.ID, m.State)
		}
	}

	// Missing text key error suggests STUDIO_RADIANCE_TEXT_API_KEY.
	lockedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"error":{"message":"auth required"}}`, http.StatusUnauthorized)
	}))
	defer lockedServer.Close()
	if err := radiance.New(mediaServer.URL, "").WithTextServer(lockedServer.URL, "").ReachText(ctx); err == nil || !strings.Contains(err.Error(), "STUDIO_RADIANCE_TEXT_API_KEY") {
		t.Fatalf("ReachText on 401 = %v, want mention of STUDIO_RADIANCE_TEXT_API_KEY", err)
	}
}

func TestFleetLoadCachesWithinTTLAndInvalidates(t *testing.T) {
	t.Parallel()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/admin/fleet" {
			hits.Add(1)
			fmt.Fprint(w, `{"version":"1.0","models":[{"id":"flux","state":"resident"}],"cards":[{"card":0,"free_bytes":1000}]}`)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	client := radiance.New(srv.URL, "")
	client.FleetTTL = 5 * 1e9 // 5s
	if _, err := client.FleetLoad(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := client.FleetLoad(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("expected 1 fleet fetch within TTL, got %d", got)
	}
	client.InvalidateFleet()
	if _, err := client.FleetLoad(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := hits.Load(); got != 2 {
		t.Fatalf("expected second fetch after InvalidateFleet, got %d", got)
	}
}

// Callers that find a list out of date together share one request, and one that leaves early doesn't
// take the answer from the rest.
func TestConcurrentRefreshesShareOneRequest(t *testing.T) {
	t.Parallel()
	var models, fleet atomic.Int32
	asked, release := make(chan struct{}, 2), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			models.Add(1)
			asked <- struct{}{}
			<-release
			fmt.Fprint(w, `{"data":[{"id":"flux"}]}`)
		case "/admin/fleet":
			fleet.Add(1)
			asked <- struct{}{}
			<-release
			fmt.Fprint(w, `{"version":"1.0","models":[{"id":"flux","state":"resident"}],"cards":[]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	client := radiance.New(srv.URL, "")
	client.ModelsTTL, client.FleetTTL = time.Minute, time.Minute
	reads := []func(context.Context) error{
		func(ctx context.Context) error { _, err := client.Models(ctx); return err },
		func(ctx context.Context) error { _, err := client.FleetLoad(ctx); return err },
	}
	leaving, leave := context.WithCancel(t.Context())
	left, done := make(chan error), make(chan error)
	for _, read := range reads {
		go func() { left <- read(leaving) }()
	}
	<-asked
	<-asked
	for _, read := range reads {
		for range 8 {
			go func() { done <- read(t.Context()) }()
		}
	}
	leave()
	for range reads {
		if err := <-left; !errors.Is(err, context.Canceled) {
			t.Errorf("a caller that left got %v", err)
		}
	}
	close(release)
	for range 8 * len(reads) {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	if models.Load() != 1 || fleet.Load() != 1 {
		t.Errorf("asked for models %d times and the fleet %d, want once each", models.Load(), fleet.Load())
	}
}
