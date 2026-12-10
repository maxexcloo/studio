package radiance

import (
	"context"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestStreamedRefusalsAreRetriedAsTheirStatusSays(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	images := func(prompt string) error {
		request := []byte(`{"model":"` + radiancefake.ImageModel + `","prompt":"` + prompt + `","stream":true}`)
		return client.Images(context.Background(), "generations", request, func(Image) error { return nil })
	}

	err := images("fixture:load-timeout")
	if _, again := Again(err); !again {
		t.Fatalf("a load timeout isn't sent again: %v", err)
	}
	err = images("fixture:refused-in-stream")
	if _, again := Again(err); again || Temporary(err) || err.Error() != "Radiance returned HTTP 400: fixture refused the steps" {
		t.Fatalf("a refused request is retried: %v", err)
	}
}
