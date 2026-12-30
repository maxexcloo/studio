package loras

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestInstallRefusesFlaggedFiles(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/model-versions/10":
			io.WriteString(w, `{"id":10,"modelId":1,"name":"v1","model":{"name":"Ink","type":"LORA","nsfw":false},"files":[{"id":1,"name":"ink.safetensors","type":"Model","primary":true,"downloadUrl":"https://civitai.com/api/download/models/10","pickleScanResult":"Danger","virusScanResult":"Success"}]}`)
		case "/model-versions/11":
			io.WriteString(w, `{"id":11,"modelId":1,"name":"v1","model":{"name":"Ink","type":"LORA","nsfw":false},"files":[{"id":2,"name":"ink.safetensors","type":"Model","primary":true,"downloadUrl":"https://civitai.com/api/download/models/11","pickleScanResult":"Success","virusScanResult":"Danger"}]}`)
		case "/model-versions/12":
			io.WriteString(w, `{"id":12,"modelId":1,"name":"v2","availability":"EarlyAccess","model":{"name":"Ink","type":"LORA","nsfw":false},"files":[{"id":3,"name":"ink.safetensors","type":"Model","primary":true,"downloadUrl":"https://civitai.com/api/download/models/12","pickleScanResult":"Success","virusScanResult":"Success"}]}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer upstream.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	deps := plugin.Services{Agent: &agent.Client{}}
	from := site.New(deps, client, "")
	s := New(deps, from, browse.New(deps, from), nil)
	for id, why := range map[string]string{"10": "flagged", "11": "flagged", "12": "early access"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/versions/"+id+"/install", nil)
		r.SetPathValue("id", id)
		plugin.HandleStatus(202, s.Install).Serve(w, r, accounts.Account{Role: accounts.Administrator})
		if w.Code != 422 || !strings.Contains(w.Body.String(), why) {
			t.Fatalf("version %s should be refused with 422, got %d: %s", id, w.Code, w.Body)
		}
	}
}
