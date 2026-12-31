package radiance

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

const cloudEmbedder = "cloud/embedder"

// hostedClient is a Radiance client whose gateway answers with handler; Radiance itself must never
// be asked.
func hostedClient(t *testing.T, handler http.HandlerFunc) *Client {
	radiance := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("Radiance was asked for %s", r.URL.Path)
	}))
	gateway := httptest.NewServer(handler)
	t.Cleanup(radiance.Close)
	t.Cleanup(gateway.Close)
	client := New(radiance.URL, "")
	client.Gateway = NewGateway(gateway.URL, "key")
	return client
}

func TestCloudEmbeddingsTakeTheGatewaysShape(t *testing.T) {
	var body string
	client := hostedClient(t, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = r.URL.Path + string(raw)
		io.WriteString(w, `{"data":[{"index":0,"embedding":[1,0]}]}`)
	})
	if _, err := client.EmbedImages(t.Context(), cloudEmbedder, []string{"data:image/jpeg;base64,AA=="}); err != nil {
		t.Fatal(err)
	}
	if want := `/v1/embeddings{"model":"cloud/embedder","input":[[{"image":{"data":"data:image/jpeg;base64,AA=="},"type":"image"}]]}`; body != want {
		t.Fatalf("images sent as %s", body)
	}
	if _, err := client.Embed(t.Context(), "cloud/provider/embedder", []string{"gum trees"}); err != nil {
		t.Fatal(err)
	}
	if want := `/v1/embeddings{"model":"provider/embedder","input":["gum trees"]}`; body != want {
		t.Fatalf("text sent as %s", body)
	}
}
