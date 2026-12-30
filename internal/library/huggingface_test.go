package library

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestHubSearchKeepsWhatRadianceLoads(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/models":
			if r.URL.Query().Get("filter") != "lora" {
				t.Errorf("a LoRA search asks for %q", r.URL.RawQuery)
			}
			w.Write([]byte(`[
{"id":"ink/wash","downloads":9,"gated":false,"tags":["lora","license:apache-2.0","base_model:flux/dev","base_model:adapter:flux/dev"],"siblings":[{"rfilename":"README.md"},{"rfilename":"wash.safetensors"},{"rfilename":"images/a b.webp"}]},
{"id":"ink/notes","downloads":3,"tags":[],"siblings":[{"rfilename":"README.md"}]}]`))
		case "/admin/fleet":
			w.Write([]byte(`{"cards":[{"card":0,"free_bytes":10000},{"card":1,"free_bytes":10000}],"models":[]}`))
		case "/api/models/ink/wash/tree/main":
			w.Write([]byte(`[{"type":"file","path":"wash.safetensors","size":2048},{"type":"file","path":"q/big.gguf","size":20000},{"type":"file","path":"README.md","size":10},{"type":"file","path":"wash.ckpt","size":9},{"type":"directory","path":"q"}]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	hub, _ := remote.New(upstream.URL, "", time.Second)
	l := library{Service: core.New(plugin.Services{Agent: agent.NewClient("http://agent.invalid", ""), Radiance: radiance.New(upstream.URL, "")}), hub: hub}
	admin := accounts.Account{Role: accounts.Administrator}

	w := httptest.NewRecorder()
	plugin.Handle(l.searchHub).Serve(w, httptest.NewRequest("GET", "/?q=ink&kind=lora", nil), admin)
	var found hubSearch
	json.Unmarshal(w.Body.Bytes(), &found)
	if len(found.Repos) != 1 || found.Repos[0].Repo != "ink/wash" || found.Repos[0].Licence != "apache-2.0" || len(found.Repos[0].Bases) != 1 || found.Repos[0].Gated || found.Repos[0].Picture != "https://huggingface.co/ink/wash/resolve/main/images/a%20b.webp" {
		t.Fatalf("search found %s", w.Body)
	}

	w = httptest.NewRecorder()
	plugin.Handle(l.hubRepoFiles).Serve(w, httptest.NewRequest("GET", "/?repo=ink/wash&kind=model", nil), admin)
	var files hubFiles
	json.Unmarshal(w.Body.Bytes(), &files)
	// The big file needs 24,000 bytes loaded, more than the two cards' 20,000.
	if len(files.Files) != 3 || files.Files[0].Refused != "" || files.Files[0].Cards != 1 || files.Files[1].Refused != "Too big for Radiance's 2 cards" || files.Files[2].Refused == "" || files.Files[0].Size != 2048 || files.Files[0].Link != "https://huggingface.co/ink/wash/resolve/main/wash.safetensors" {
		t.Fatalf("files listed %s", w.Body)
	}
}

// Chat holds every install until the administrator allows it, whatever its link.
func TestInstallAsksInChat(t *testing.T) {
	t.Parallel()
	tool := library{Service: core.New(plugin.Services{Agent: agent.NewClient("http://agent.invalid", "")})}.tools()["install"]
	for _, args := range []string{`{"link":"https://civitai.com/models/1"}`, `{"link":"https://huggingface.co/a/b.safetensors","kind":"model"}`, `{}`} {
		if tool.Asks == nil || !tool.Asks(json.RawMessage(args)) {
			t.Errorf("install runs without asking for %s", args)
		}
	}
}
