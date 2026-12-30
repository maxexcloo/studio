package browse

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// The shapes are those Civitai's listing gives, under neutral names.
func TestEveryModelAndLoRAIsReadOnce(t *testing.T) {
	t.Parallel()
	named := func(id, name, kind, file string) string {
		return `{"id":` + id + `,"modelId":1,"name":"v1","baseModel":"SDXL 1.0","model":{"name":"` + name + `","type":"` + kind + `","nsfw":` +
			map[bool]string{true: "true", false: "false"}[name == "Dusk"] + `},"files":[{"name":"` + file + `"}]}`
	}
	moss, fern := named("30", "Moss", "Checkpoint", "moss_fp16.safetensors"), named("31", "Fern", "LORA", "fern-v1.safetensors")
	replies := map[string]string{
		"/model-versions/30": moss, "/model-versions/by-hash/AABBCCDD11": moss,
		"/model-versions/31": fern, "/model-versions/by-hash/1122334455": fern,
		"/model-versions/32": named("32", "Dusk", "LORA", "dusk.safetensors"),
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if replies[r.URL.Path] == "" {
			w.WriteHeader(404)
			return
		}
		io.WriteString(w, replies[r.URL.Path])
	}))
	defer upstream.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	from := site.New(plugin.Services{}, client, "")
	s := New(plugin.Services{}, from)
	for name, test := range map[string]struct {
		meta     string
		versions []int64
		want     string
	}{
		"versions alone":               {`null`, []int64{31, 30}, "30 Moss, 31 Fern"},
		"files alone":                  {`{"resources":[{"name":"reed","type":"lora","weight":0.5}],"Model":"tide"}`, nil, "0 tide, 0 reed 0.5"},
		"files with hashes & versions": {`{"resources":[{"name":"mossy","type":"model","hash":"aabbccdd11"},{"name":"fern","type":"lora","weight":0.7,"hash":"1122334455"},{"name":"reed","type":"lora","weight":0.5}],"Model":"mossy"}`, []int64{30, 31}, "30 Moss, 31 Fern 0.7, 0 reed 0.5"},
		"a file by its version's name": {`{"additionalResources":[{"name":"fern-v1.safetensors","type":"lora","strength":1.1}],"models":["Dir\\\\tide.safetensors"]}`, []int64{31, 30}, "30 Moss, 31 Fern 1.1"},
		"additional resources":         {`{"additionalResources":[{"name":"reed.safetensors","type":"lora","strength":1.1}],"vaes":["ae.safetensors"],"models":["tide.safetensors"],"Model":"tide"}`, nil, "0 tide, 0 reed 1.1, 0 ae"},
		"Civitai's own names":          {`{"additionalResources":[{"name":"urn:air:sdxl:lora:civitai:1@31","type":"lora","strength":0.4}]}`, []int64{31}, "31 Fern 0.4"},
		"hashes & a prompt's LoRAs":    {`{"prompt":"a tern <lora:fern:0.8> <lora:reed:0.6>","hashes":{"model":"aabbccdd11","lora:fern":"1122334455","LORA:sedge":"9988776655"}}`, nil, "30 Moss, 31 Fern 0.8, 0 reed 0.6, 0 sedge"},
		"one file by two names":        {`{"resources":[{"name":"reed","type":"lora","hash":"99887766554433"},{"name":"reed_v1","type":"lora","weight":0.3,"hash":"9988776655"}]}`, nil, "0 reed 0.3"},
		"two local models":             {`{"resources":[{"name":"moss","type":"model","hash":"aabbccdd11"},{"name":"tide","type":"model"}]}`, nil, "30 Moss, 0 tide"},
		"one the account may not see":  {`null`, []int64{32}, "32 "},
	} {
		got, whole := s.named(t.Context(), accounts.Account{}, madewith.Read([]byte(test.meta), test.versions).Resources)
		var said []string
		for _, r := range got {
			line := strconv.FormatInt(r.VersionID, 10) + " " + r.Name
			if r.Weight != 0 {
				line += " " + strconv.FormatFloat(r.Weight, 'g', -1, 64)
			}
			said = append(said, line)
		}
		if strings.Join(said, ", ") != test.want || !whole {
			t.Errorf("%s: %q, want %q", name, strings.Join(said, ", "), test.want)
		}
	}
}
