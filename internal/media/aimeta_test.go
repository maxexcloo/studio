package media

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

// pngWith writes a PNG's signature and chunks, then image data, which the reader stops at.
func pngWith(chunks ...[2]string) []byte {
	var b bytes.Buffer
	b.Write(pngSignature)
	for _, chunk := range append(chunks, [2]string{"IDAT", "pixels"}, [2]string{"IEND", ""}) {
		binary.Write(&b, binary.BigEndian, uint32(len(chunk[1])))
		b.WriteString(chunk[0] + chunk[1])
		b.Write([]byte{0, 0, 0, 0})
	}
	return b.Bytes()
}

func TestAIMetadataFromAutomatic1111AndComfyUI(t *testing.T) {
	t.Parallel()
	a1111, ok := ReadAIMetadata(bytes.NewReader(pngWith([2]string{"tEXt", "parameters\x00a red fox, snow\nat dawn\nNegative prompt: blurry\nSteps: 20, Sampler: Euler, Seed: 42, Size: 512x512, Model: dreamshaper_8, Version: 1"})))
	if !ok || !reflect.DeepEqual(a1111, AIMetadata{Tool: "Automatic1111", Prompt: "a red fox, snow\nat dawn", Negative: "blurry", Model: "dreamshaper_8", Seed: "42", Steps: "20", Sampler: "Euler"}) {
		t.Fatalf("A1111 = %+v, %v", a1111, ok)
	}
	graph := `{"3":{"class_type":"KSampler","inputs":{"seed":7,"cfg":3.5,"positive":["6",0],"negative":["7",0]}},
"4":{"class_type":"CheckpointLoaderSimple","inputs":{"ckpt_name":"flux.safetensors"}},
"5":{"class_type":"LoraLoader","inputs":{"lora_name":"style/film.safetensors","strength_model":0.6}},
"6":{"class_type":"CLIPTextEncode","inputs":{"text":"a heron"}},"7":{"class_type":"CLIPTextEncode","inputs":{"text":"noise"}}}`
	var packed bytes.Buffer
	z := zlib.NewWriter(&packed)
	z.Write([]byte(graph))
	z.Close()
	comfy, ok := ReadAIMetadata(bytes.NewReader(pngWith([2]string{"iTXt", "prompt\x00\x01\x00\x00\x00" + packed.String()}, [2]string{"tEXt", "workflow\x00{}"})))
	if !ok || !reflect.DeepEqual(comfy, AIMetadata{Tool: "ComfyUI", Prompt: "a heron", Negative: "noise", Model: "flux.safetensors", Seed: "7",
		Guidance: "3.5", Resources: []AIResource{{Name: "film", Type: "lora", Weight: 0.6}}}) {
		t.Fatalf("ComfyUI = %+v, %v", comfy, ok)
	}
	if _, ok := ReadAIMetadata(bytes.NewReader(pngWith([2]string{"tEXt", "Software\x00GIMP"}))); ok {
		t.Fatal("an image without generation metadata read as having some")
	}
	if _, ok := ReadAIMetadata(bytes.NewReader([]byte("\xff\xd8\xff not a png"))); ok {
		t.Fatal("a JPEG read as having PNG metadata")
	}
}

func TestImportsKeepTheirAIMetadata(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "upload")
	if err := os.WriteFile(path, pngWith([2]string{"tEXt", "parameters\x00a gum tree\nSteps: 9, Seed: 99, Model: sdxl"}), 0o600); err != nil {
		t.Fatal(err)
	}
	record := store.Media{Kind: "image", SourceMetadata: json.RawMessage(`{"source":"https://example.com/p"}`)}
	keepAIMetadata(&record, path)
	var metadata map[string]any
	_ = json.Unmarshal(record.SourceMetadata, &metadata)
	if record.Prompt != "a gum tree" || record.Settings.Seed == nil || *record.Settings.Seed != 99 || metadata["model_name"] != "sdxl" ||
		metadata["metadata"] != "Automatic1111" || metadata["source"] != "https://example.com/p" {
		t.Fatalf("record = %q %+v %v", record.Prompt, record.Settings, metadata)
	}
	generated := store.Media{Kind: "image", Prompt: "made here"}
	keepAIMetadata(&generated, path)
	if generated.Prompt != "made here" || generated.SourceMetadata != nil || generated.Settings.Seed != nil {
		t.Fatalf("a generated item's settings changed: %+v", generated)
	}
}

func TestPromptsPeopleShareInText(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]AIMetadata{
		"Made this today.\n\na red fox, snow\nNegative prompt: blurry\nSteps: 20, Sampler: Euler, Seed: 42, Model: sdxl\n\nThanks": {
			Tool: "Automatic1111", Prompt: "a red fox, snow", Negative: "blurry", Model: "sdxl", Seed: "42", Steps: "20", Sampler: "Euler"},
		"a heron at dawn\n\nNegative prompt: noise\n\nSteps: 9, Seed: 7": {Tool: "Automatic1111", Prompt: "a heron at dawn", Negative: "noise", Seed: "7", Steps: "9"},
		"Some notes\nPrompt: a gum tree in morning fog":                  {Prompt: "a gum tree in morning fog"},
		"Prompt used:\n\na gum tree in morning fog":                      {Prompt: "a gum tree in morning fog"},
	} {
		if got, ok := ReadAIText(text); !ok || !reflect.DeepEqual(got, want) {
			t.Errorf("ReadAIText(%q) = %+v, %v; want %+v", text, got, ok, want)
		}
	}
	for _, text := range []string{"", "Which prompt works best here?", "Steps: climb the hill", "Prompt: yes"} {
		if got, ok := ReadAIText(text); ok {
			t.Errorf("ReadAIText(%q) = %+v; want none", text, got)
		}
	}
}
