package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestLoRAsNeverReachAModelThatTakesNone(t *testing.T) {
	fake := radiancefake.New()
	var mu sync.Mutex
	var sent string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			// Like FastH3, whose radiance.yaml entry has no lora-dir.
			io.WriteString(w, `{"object":"list","data":[{"id":"`+radiancefake.ImageModel+`","state":"resident","capabilities":{"image_generation":true,"loras":false},"metadata":{"lora_base_models":["Flux.1 D"]}}]}`)
			return
		case "/v1/images/generations":
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			sent = string(body)
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	res := apitest.Request(t, f, "GET", "/api/models", "", nil, 200)
	var listed struct {
		Data []struct {
			ID        string
			LoRABases []string `json:"loraBases"`
		}
	}
	if err := json.NewDecoder(res.Body).Decode(&listed); err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if len(listed.Data) != 1 || len(listed.Data[0].LoRABases) != 0 {
		t.Fatalf("model with loras:false advertised loraBases: %+v", listed.Data)
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","loras":[{"name":"`+radiancefake.Adapter+`","strength":0.8}]}}`, nil, 202).Body.Close()
	apitest.EventOf(t, events, "job.done")
	mu.Lock()
	defer mu.Unlock()
	if sent == "" || strings.Contains(sent, "lora") {
		t.Fatalf("Radiance was sent %s", sent)
	}
}
