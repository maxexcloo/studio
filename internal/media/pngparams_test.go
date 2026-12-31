package media

import (
	"bytes"
	"image"
	"image/png"
	"io"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestParametersWrittenIntoAPNGReadBack(t *testing.T) {
	t.Parallel()
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewGray(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	steps, guidance, seed := int64(20), 4.5, provenance.Seed(42)
	record := items.Media{Prompt: "a fox", Model: "flux-dev-q8", Width: 1024, Height: 768, Settings: provenance.Settings{
		Sent: "a red fox, café at dawn", Negative: "blurry", Steps: &steps, Guidance: &guidance, Seed: &seed, Sampler: "euler", Size: "512x512",
		LoRAs: []provenance.LoRA{{Name: "film-grain-v2", Strength: 0.8}},
	}}
	names := map[string]string{"flux-dev-q8": "Flux: Dev", "film-grain-v2": "Film Grain"}
	name := func(_, id string) string { return names[id] }
	text := Parameters(record, name)
	if want := "a red fox, café at dawn <lora:Film Grain:0.8>\nNegative prompt: blurry\n" +
		`Steps: 20, Sampler: euler, CFG scale: 4.5, Seed: 42, Size: 1024x768, Model: "Flux: Dev"`; text != want {
		t.Fatalf("parameters = %q, want %q", text, want)
	}
	// A cloud picture holds few settings, and a prompt outside Latin-1 takes the other chunk type.
	cloud := Parameters(items.Media{Prompt: "キツネ", Model: "flux-dev-q8", Settings: provenance.Settings{Size: "1024x1024"}}, name)
	for text, kind := range map[string]string{text: "tEXt", cloud: "iTXt"} {
		// Written twice, the file holds the later text alone.
		body := WithParameters(WithParameters(io.NopCloser(bytes.NewReader(picture.Bytes())), "an earlier prompt"), text)
		written, err := io.ReadAll(body)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Count(string(written), "parameters") != 1 || !bytes.Contains(written, []byte(kind+"parameters")) {
			t.Fatalf("%q was not written once as %s: %q", text, kind, written)
		}
		if _, err := png.Decode(bytes.NewReader(written)); err != nil {
			t.Fatalf("the written PNG no longer decodes: %v", err)
		}
		meta, _ := ReadAIMetadata(bytes.NewReader(written))
		prompt, _, _ := strings.Cut(text, "\n")
		if meta.Prompt != prompt || meta.Model != "Flux: Dev" || (kind == "tEXt") != (meta.Seed == "42" && meta.Negative == "blurry") {
			t.Fatalf("read back %+v from %q", meta, text)
		}
		stripped, _ := StripMetadata(bytes.NewReader(written))
		if got, _ := io.ReadAll(stripped); !bytes.Equal(got, picture.Bytes()) {
			t.Fatal("stripping the written PNG did not give the picture back")
		}
	}
	other := "\xff\xd8\xff not a png, and longer than a PNG's head so it is read as one would be"
	if got, _ := io.ReadAll(WithParameters(io.NopCloser(strings.NewReader(other)), text)); string(got) != other {
		t.Fatalf("a JPEG changed: %q", got)
	}
}
