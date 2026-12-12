package radiance

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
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

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Radiance holds a video request until the model loads, which can wait behind another long video.
func TestVideoRequestWaitsWhileRadianceIsBusy(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := New("http://radiance", "")
		client.patient.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
			select {
			case <-time.After(time.Hour):
			case <-r.Context().Done():
				return nil, r.Context().Err()
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"video-1","status":"queued"}`))}, nil
		})
		video, err := client.StartVideo(t.Context(), map[string]json.RawMessage{"prompt": json.RawMessage(`"a gum tree"`)})
		if err != nil || video.ID != "video-1" {
			t.Fatalf("video = %+v, %v", video, err)
		}
	})
}
