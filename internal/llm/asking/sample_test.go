package asking

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestChatRecordsRadianceTimingsAndGatewayModels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}],"+
			"\"timings\":{\"prompt_ms\":5,\"prompt_per_second\":900,\"predicted_per_second\":60}}\n\n"+
			"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3,\"prompt_tokens_details\":{\"cached_tokens\":8}}}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	local, gateway := radiance.New(server.URL, ""), radiance.NewGateway(server.URL, "")
	local.Samples, gateway.Samples = Recording(db.Statistics), Recording(db.Statistics)
	for _, c := range []struct {
		client *radiance.Client
		model  string
		job    string
	}{{local, "talker", ""}, {gateway, "openai/gpt", "title"}} {
		ctx := t.Context()
		if c.job != "" {
			ctx = WithJob(ctx, c.job)
		}
		if _, err := Ask(ctx, c.client, c.model, []radiance.ChatMessage{{Role: "user", Content: "Hello"}}, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	got, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil || len(got) != 2 {
		t.Fatalf("want both models' samples, got %+v %v", got, err)
	}
	cloud, talker := got[0], got[1]
	if cloud.Model != "cloud/openai/gpt" || cloud.Provider != provenance.ProviderCloud || cloud.Kind != "title" || cloud.CachedTokens != 8 {
		t.Errorf("gateway sample: %+v", cloud)
	}
	if talker.Model != "talker" || talker.Provider != provenance.ProviderRadiance || talker.PrefillTPS == nil || *talker.PrefillTPS != 900 ||
		*talker.DecodeTPS != 60 || talker.PromptTokens != 12 || talker.OutputTokens != 3 || talker.TTFTMs == nil ||
		talker.FirstAnswerMs != nil || talker.Kind != "chat" {
		t.Errorf("Radiance sample: %+v", talker)
	}
}

func TestChatRecordsFirstAnswerAfterReasoning(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, _ := w.(http.Flusher)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hmm\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Answer\"},\"finish_reason\":\"stop\"}]}\n\n"+
			"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":4}}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	client := radiance.New(server.URL, "")
	client.Samples = Recording(db.Statistics)
	if _, err := Ask(t.Context(), client, "thinker", []radiance.ChatMessage{{Role: "user", Content: "Hi"}}, nil, nil); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	got, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil || len(got) != 1 || got[0].TTFTMs == nil || got[0].FirstAnswerMs == nil || *got[0].FirstAnswerMs < *got[0].TTFTMs {
		t.Fatalf("reasoning sample: %+v %v", got, err)
	}
}

func TestChatRecordsInlineThinkFirstAnswerAndKeepsTTFTWhenLoadedWithoutPromptMs(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, ": loading model thinker\n\n"+
			"data: {\"choices\":[{\"delta\":{\"content\":\"<think\"}}]}\n\n"+
			"data: {\"choices\":[{\"delta\":{\"content\":\">hmm</think>\"}}]}\n\n"+
			"data: {\"choices\":[{\"delta\":{\"content\":\"Answer\"},\"finish_reason\":\"stop\"}]}\n\n"+
			"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":4}}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	client := radiance.New(server.URL, "")
	client.Samples = Recording(db.Statistics)
	if _, err := Ask(t.Context(), client, "thinker", []radiance.ChatMessage{{Role: "user", Content: "Hi"}}, nil, nil); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	got, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil || len(got) != 1 || got[0].TTFTMs == nil || *got[0].TTFTMs <= 0 || got[0].FirstAnswerMs == nil {
		t.Fatalf("inline think sample: %+v %v", got, err)
	}
}

// A client without a store to record in is told nothing, rather than handed a recording of none.
func TestNoStoreRecordsNothing(t *testing.T) {
	t.Parallel()
	if kept := Recording(nil); kept != nil {
		t.Errorf("no store gives %#v, want nothing to tell", kept)
	}
}
