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

	"github.com/maxexcloo/studio/internal/store/items"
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
	record := items.Media{Kind: "image", SourceMetadata: json.RawMessage(`{"source":"https://example.com/p"}`)}
	keepAIMetadata(&record, path)
	var metadata map[string]any
	_ = json.Unmarshal(record.SourceMetadata, &metadata)
	if record.Prompt != "a gum tree" || record.Settings.Seed == nil || *record.Settings.Seed != 99 || metadata["model_name"] != "sdxl" ||
		metadata["metadata"] != "Automatic1111" || metadata["source"] != "https://example.com/p" {
		t.Fatalf("record = %q %+v %v", record.Prompt, record.Settings, metadata)
	}
	generated := items.Media{Kind: "image", Prompt: "made here"}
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
	labelled, ok := ReadAIText("Prompt: a golden heron at sunset <lora:ink:0.7>\nNegative prompt: blurry, lowres\nModel: Flux 2\nSteps: 28\nCFG: 3.5\nSeed: 12345")
	if !ok || labelled.Prompt != "a golden heron at sunset <lora:ink:0.7>" || labelled.Negative != "blurry, lowres" ||
		labelled.Model != "Flux 2" || labelled.Steps != "28" || labelled.Guidance != "3.5" || labelled.Seed != "12345" ||
		len(labelled.Resources) != 1 || labelled.Resources[0].Name != "ink" {
		t.Fatalf("labelled ReadAIText = %+v, %v", labelled, ok)
	}
}

func TestAIMetadataFromModernComfyAndDistilledA1111(t *testing.T) {
	t.Parallel()
	// Post-IDAT PNG chunk with Distilled CFG Scale and Lora hashes.
	var postIDAT bytes.Buffer
	postIDAT.Write(pngSignature)
	for _, chunk := range [][2]string{
		{"IDAT", "pixels"},
		{"tEXt", `parameters` + "\x00" + `a heron <lora:ink:0.8>` + "\n" + `Steps: 20, CFG scale: 1, Distilled CFG Scale: 3.5, Seed: 77, Lora hashes: "ink: abc123def4, film: 9988776655"`},
		{"IEND", ""},
	} {
		binary.Write(&postIDAT, binary.BigEndian, uint32(len(chunk[1])))
		postIDAT.WriteString(chunk[0] + chunk[1])
		postIDAT.Write([]byte{0, 0, 0, 0})
	}
	a, ok := ReadAIMetadata(bytes.NewReader(postIDAT.Bytes()))
	if !ok || a.Guidance != "3.5" || len(a.Resources) != 2 ||
		a.Resources[0] != (AIResource{Name: "film", Type: "lora", Hash: "9988776655"}) ||
		a.Resources[1] != (AIResource{Name: "ink", Type: "lora", Weight: 0.8, Hash: "abc123def4"}) {
		t.Fatalf("post-IDAT A1111 = %+v, %v", a, ok)
	}

	// Modern Flux/Wan SamplerCustomAdvanced + FluxGuidance + Power Lora Loader (rgthree).
	modern := `{
		"1":{"class_type":"UnetLoaderGGUF","inputs":{"unet_name":"flux2-dev-q8.gguf"}},
		"2":{"class_type":"Power Lora Loader (rgthree)","inputs":{"lora_1":{"on":true,"lora":"styles/ink.safetensors","strength":0.75},"lora_2":{"on":false,"lora":"off.safetensors","strength":1}}},
		"3":{"class_type":"CLIPTextEncodeFlux","inputs":{"clip_l":"short","t5xxl":"a misty river valley at dawn"}},
		"4":{"class_type":"FluxGuidance","inputs":{"conditioning":["3",0],"guidance":3.5}},
		"5":{"class_type":"BasicGuider","inputs":{"conditioning":["4",0]}},
		"6":{"class_type":"RandomNoise","inputs":{"noise_seed":987654}},
		"7":{"class_type":"KSamplerSelect","inputs":{"sampler_name":"euler"}},
		"8":{"class_type":"BasicScheduler","inputs":{"steps":24,"scheduler":"simple"}},
		"9":{"class_type":"SamplerCustomAdvanced","inputs":{"guider":["5",0],"noise":["6",0],"sampler":["7",0],"sigmas":["8",0]}}
	}`
	meta, ok := ReadComfy(modern)
	if !ok || meta.Prompt != "a misty river valley at dawn" || meta.Guidance != "3.5" || meta.Seed != "987654" ||
		meta.Steps != "24" || meta.Sampler != "euler" || meta.Scheduler != "simple" || meta.Model != "flux2-dev-q8.gguf" ||
		!reflect.DeepEqual(meta.Resources, []AIResource{{Name: "ink", Type: "lora", Weight: 0.75}}) {
		t.Fatalf("modern ComfyUI = %+v, %v", meta, ok)
	}
}

// buildTIFFUserComment creates a minimal little-endian TIFF/EXIF payload with a single Exif UserComment.
func buildTIFFUserComment(comment []byte) []byte {
	var tiff bytes.Buffer
	// Header: II, 42, IFD0 at 8.
	tiff.Write([]byte{'I', 'I', 42, 0, 8, 0, 0, 0})
	// IFD0 at 8: 1 entry (ExifIFDPointer 0x8769 -> offset 26), next IFD = 0.
	binary.Write(&tiff, binary.LittleEndian, uint16(1))
	binary.Write(&tiff, binary.LittleEndian, uint16(0x8769))
	binary.Write(&tiff, binary.LittleEndian, uint16(4))
	binary.Write(&tiff, binary.LittleEndian, uint32(1))
	binary.Write(&tiff, binary.LittleEndian, uint32(26))
	binary.Write(&tiff, binary.LittleEndian, uint32(0))
	// Exif IFD at 26: 1 entry (UserComment 0x9286 -> offset 44), next IFD = 0.
	binary.Write(&tiff, binary.LittleEndian, uint16(1))
	binary.Write(&tiff, binary.LittleEndian, uint16(0x9286))
	binary.Write(&tiff, binary.LittleEndian, uint16(7))
	binary.Write(&tiff, binary.LittleEndian, uint32(len(comment)))
	binary.Write(&tiff, binary.LittleEndian, uint32(44))
	binary.Write(&tiff, binary.LittleEndian, uint32(0))
	tiff.Write(comment)
	return tiff.Bytes()
}

func TestAIMetadataFromJPEGAndWebPExif(t *testing.T) {
	t.Parallel()
	// UNICODE UTF-16BE UserComment (as A1111/Piexif writes into JPEG/WebP).
	params := "a red fox in snow\nNegative prompt: blurry\nSteps: 18, Seed: 55, Model: flux2"
	var uc bytes.Buffer
	uc.WriteString("UNICODE\x00")
	for _, r := range params {
		binary.Write(&uc, binary.BigEndian, uint16(r))
	}
	exif := append([]byte("Exif\x00\x00"), buildTIFFUserComment(uc.Bytes())...)

	// JPEG APP1 segment.
	var jpg bytes.Buffer
	jpg.Write([]byte{0xff, 0xd8, 0xff, 0xe1})
	binary.Write(&jpg, binary.BigEndian, uint16(len(exif)+2))
	jpg.Write(exif)
	jpg.Write([]byte{0xff, 0xda, 0x00, 0x02, 0xff, 0xd9})
	gotJPG, ok := ReadAIMetadata(bytes.NewReader(jpg.Bytes()))
	if !ok || gotJPG.Tool != "Automatic1111" || gotJPG.Prompt != "a red fox in snow" || gotJPG.Negative != "blurry" || gotJPG.Seed != "55" || gotJPG.Model != "flux2" {
		t.Fatalf("JPEG EXIF = %+v, %v", gotJPG, ok)
	}

	// WebP RIFF EXIF chunk.
	var webp bytes.Buffer
	webp.WriteString("RIFF")
	binary.Write(&webp, binary.LittleEndian, uint32(4+8+len(exif)+(len(exif)&1)))
	webp.WriteString("WEBPEXIF")
	binary.Write(&webp, binary.LittleEndian, uint32(len(exif)))
	webp.Write(exif)
	if len(exif)&1 == 1 {
		webp.WriteByte(0)
	}
	gotWebP, ok := ReadAIMetadata(bytes.NewReader(webp.Bytes()))
	if !ok || gotWebP.Prompt != "a red fox in snow" || gotWebP.Seed != "55" {
		t.Fatalf("WebP EXIF = %+v, %v", gotWebP, ok)
	}
}
