package civitai

import (
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func TestReadGenerationTakesWhatEachToolWrites(t *testing.T) {
	t.Parallel()
	onsite := readGeneration([]byte(`{"prompt":" a fox ","steps":8,"cfgScale":1.5,"seed":4848972692747391000,"sampler":"euler",
		"civitaiResources":[{"type":"checkpoint","modelVersionId":30},{"type":"lora","weight":0.4,"modelVersionId":31}],
		"resources":[{"name":"inkling","type":"lora","weight":0.4}]}`), []int64{30, 31, 32})
	want := &generation{Prompt: "a fox", Steps: "8", Guidance: "1.5", Seed: "4848972692747391000", Sampler: "euler",
		Resources: []resource{{VersionID: 30, Type: "checkpoint"}, {VersionID: 31, Name: "inkling", Type: "lora", Weight: 0.4}, {VersionID: 32}}}
	if !reflect.DeepEqual(onsite, want) {
		t.Fatalf("on-site: %+v", onsite)
	}
	file := readGeneration([]byte(`{"meta":{"prompt":"a moth","comfy":"{}","Schedule type":"Karras",
		"resources":[{"name":"ink","type":"lora","hash":"43C97C9EBF","weight":"0.8"},{"type":"model"}]}}`), nil)
	if file.Tool != "ComfyUI" || file.Scheduler != "Karras" || !reflect.DeepEqual(file.Resources, []resource{{Hash: "43C97C9EBF", Name: "ink", Type: "lora", Weight: 0.8}}) {
		t.Fatalf("file: %+v", file)
	}
	numbered := readGeneration([]byte(`{"prompt":"a tern","Clip skip":"2","VAE":"ae","Lora_0 Model name":"film","Lora_0 Strength model":0.6}`), nil)
	if !reflect.DeepEqual(numbered.Resources, []resource{{Name: "film", Type: "lora", Weight: 0.6}}) ||
		!reflect.DeepEqual(numbered.Settings, []setting{{"Clip Skip", "2"}, {"VAE", "ae"}}) {
		t.Fatalf("numbered: %+v", numbered)
	}
	called := readGeneration([]byte(`{"prompt":"a tern <lora:ink:0.7>"}`), nil)
	if !reflect.DeepEqual(called.Resources, []resource{{Name: "ink", Type: "lora", Weight: 0.7}}) {
		t.Fatalf("called by its prompt: %+v", called)
	}
	for raw, want := range map[string]float64{`{"duration":6}`: 6, `{"meta":{"frames":"48","fps":16}}`: 3, `{"prompt":"a fox"}`: 0} {
		if got := clipSeconds("video", []byte(raw)); got != want {
			t.Fatalf("%s runs %v s, want %v", raw, got, want)
		}
	}
	for _, raw := range []string{`null`, `{}`, `{"width":512}`, ``} {
		if g := readGeneration([]byte(raw), nil); g != nil {
			t.Fatalf("%q lists no settings: %+v", raw, g)
		}
	}
	// ComfyUI graph embedded in meta.comfy fills missing prompt, settings and LoRAs.
	comfyMeta := readGeneration([]byte(`{"comfy":"{\"1\":{\"class_type\":\"CLIPTextEncode\",\"inputs\":{\"text\":\"an owl in pine trees\"}},\"2\":{\"class_type\":\"KSampler\",\"inputs\":{\"positive\":[\"1\",0],\"seed\":99,\"steps\":12,\"cfg\":4}},\"3\":{\"class_type\":\"LoraLoader\",\"inputs\":{\"lora_name\":\"pine.safetensors\",\"strength_model\":0.5}}}"}`), nil)
	if comfyMeta == nil || comfyMeta.Tool != "ComfyUI" || comfyMeta.Prompt != "an owl in pine trees" || comfyMeta.Seed != "99" ||
		len(comfyMeta.Resources) != 1 || comfyMeta.Resources[0].Name != "pine" {
		t.Fatalf("comfyMeta = %+v", comfyMeta)
	}
	// Hashes map and Distilled CFG Scale fallback.
	hashed := readGeneration([]byte(`{"prompt":"a lantern","cfgScale":1,"Distilled CFG Scale":3.5,"hashes":{"model":"aabbccdd11","lora:glow":"1122334455"}}`), nil)
	if hashed == nil || hashed.Guidance != "3.5" || len(hashed.Resources) != 2 ||
		hashed.Resources[1] != (resource{Hash: "1122334455", Name: "glow", Type: "lora"}) ||
		hashed.Resources[0] != (resource{Hash: "aabbccdd11", Type: "model"}) {
		t.Fatalf("hashed = %+v", hashed)
	}
}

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
	s := &service{client: client, cache: &answers{entries: map[string]answer{}}}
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
		got, whole := s.named(t.Context(), store.Account{}, readGeneration([]byte(test.meta), test.versions).Resources)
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
