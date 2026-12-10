package radiance

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestGenerationRequestsWaitForRadianceToLoadTheModel(t *testing.T) {
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			time.Sleep(200 * time.Millisecond)
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	client.http.Transport.(*http.Transport).ResponseHeaderTimeout = 50 * time.Millisecond
	ctx := context.Background()

	request := []byte(`{"model":"` + radiancefake.ImageModel + `","prompt":"a gum tree","stream":true}`)
	images := 0
	if err := client.Images(ctx, "generations", request, func(Image) error { images++; return nil }); err != nil || images == 0 {
		t.Fatalf("images = %d, %v", images, err)
	}
	video, err := client.StartVideo(ctx, map[string]json.RawMessage{
		"model": json.RawMessage(`"` + radiancefake.VideoModel + `"`), "prompt": json.RawMessage(`"a gum tree"`),
	})
	if err != nil || video.ID == "" {
		t.Fatalf("video = %+v, %v", video, err)
	}
}
