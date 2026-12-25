package civitai

import (
	"reflect"
	"testing"
)

func TestReadGenerationTakesWhatEachToolWrites(t *testing.T) {
	t.Parallel()
	onsite := readGeneration([]byte(`{"prompt":" a fox ","steps":8,"cfgScale":1.5,"seed":4848972692747391000,"sampler":"euler",
		"civitaiResources":[{"type":"checkpoint","modelVersionId":30},{"type":"lora","weight":0.4,"modelVersionId":31}],
		"resources":[{"name":"ignored","hash":"abc"}]}`), []int64{30, 31, 32})
	want := &generation{Prompt: "a fox", Steps: "8", Guidance: "1.5", Seed: "4848972692747391000", Sampler: "euler",
		Resources: []resource{{VersionID: 30, Type: "checkpoint"}, {VersionID: 31, Type: "lora", Weight: 0.4}, {VersionID: 32}}}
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
		hashed.Resources[0] != (resource{Hash: "1122334455", Name: "glow", Type: "lora"}) ||
		hashed.Resources[1] != (resource{Hash: "aabbccdd11", Type: "model"}) {
		t.Fatalf("hashed = %+v", hashed)
	}
}
