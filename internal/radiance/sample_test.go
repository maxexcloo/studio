package radiance

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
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
	local, gateway := New(server.URL, ""), NewGateway(server.URL, "")
	local.Samples, gateway.Samples = db, db
	for _, c := range []struct {
		client *Client
		model  string
		job    string
	}{{local, "talker", ""}, {gateway, "openai/gpt", "title"}} {
		ctx := t.Context()
		if c.job != "" {
			ctx = WithJob(ctx, c.job)
		}
		if _, err := c.client.Chat(ctx, c.model, []ChatMessage{{Role: "user", Content: "Hello"}}, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.KeepSamples(ctx)
	got, err := db.Performance(t.Context(), 30)
	if err != nil || len(got) != 2 {
		t.Fatalf("want both models' samples, got %+v %v", got, err)
	}
	cloud, talker := got[0], got[1]
	if cloud.Model != "cloud/openai/gpt" || cloud.Provider != store.ProviderCloud || cloud.Kind != "title" || cloud.CachedTokens != 8 {
		t.Errorf("gateway sample: %+v", cloud)
	}
	if talker.Model != "talker" || talker.Provider != store.ProviderRadiance || talker.PrefillTPS == nil || *talker.PrefillTPS != 900 ||
		*talker.DecodeTPS != 60 || talker.PromptTokens != 12 || talker.OutputTokens != 3 || talker.TTFTMs == nil ||
		talker.Kind != "chat" {
		t.Errorf("Radiance sample: %+v", talker)
	}
}
