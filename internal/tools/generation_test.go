package tools

import (
	"encoding/json"
	"fmt"
	"github.com/maxexcloo/studio/internal/library"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestSizeForKeepsWithinTheCard(t *testing.T) {
	for _, c := range []struct {
		args generateArgs
		card queue.Capabilities
		want string
	}{
		{generateArgs{Kind: "video", Aspect: "16:9", Resolution: "720p"}, queue.Capabilities{}, "1280x720"},
		// A card's pixel limit caps a video's named resolution, and its multiple divides each side.
		{generateArgs{Kind: "video", Resolution: "1080p"}, queue.Capabilities{MaxPixels: 1280 * 720, SizeMultiple: 64}, "1280x704"},
		// An aspect takes the card's default canvas, as a model made for 2048x2048 breaks well
		// below it, else about a megapixel.
		{generateArgs{Kind: "image", Aspect: "1:1"}, queue.Capabilities{DefaultSize: "2048x2048"}, "2048x2048"},
		{generateArgs{Kind: "image", Aspect: "16:9"}, queue.Capabilities{DefaultSize: "1408x1408"}, "1872x1056"},
		// Assistants also write an aspect as a word or a fraction.
		{generateArgs{Kind: "image", Aspect: "16/9"}, queue.Capabilities{}, "1360x768"},
		{generateArgs{Kind: "image", Aspect: "Portrait"}, queue.Capabilities{}, "832x1248"},
		{generateArgs{Kind: "image", Aspect: "wide"}, queue.Capabilities{}, "1248x832"},
		{generateArgs{Kind: "image", Aspect: "square"}, queue.Capabilities{DefaultSize: "1728x1152"}, "1408x1408"},
		// An image tier is the canvas the model makes natively.
		{generateArgs{Kind: "image", Resolution: "1K"}, queue.Capabilities{}, "1024x1024"},
		{generateArgs{Kind: "image", Aspect: "16:9", Resolution: "2k"}, queue.Capabilities{MaxPixels: 2048 * 2048}, "2720x1536"},
	} {
		got, err := sizeFor(c.args, c.card)
		if err != nil || got != c.want {
			t.Errorf("sizeFor(%+v, %+v) = %s, %v; want %s", c.args, c.card, got, err, c.want)
		}
	}
	if _, err := sizeFor(generateArgs{Kind: "image", Resolution: "4K"}, queue.Capabilities{}); err == nil {
		t.Error("an image resolution beyond the card's canvas was accepted")
	}
	if _, err := sizeFor(generateArgs{Kind: "image", Resolution: "2K"}, queue.Capabilities{MaxPixels: 1536 * 1536}); err == nil || !strings.Contains(err.Error(), "choose 1K") {
		t.Errorf("a tier the model doesn't make natively: %v", err)
	}
}

// TestLoRAsTakeTheirLibraryStrength checks that a LoRA given no strength runs at its record's (at
// full without one), that zero leaves it out, and that a strength outside the record's range (or
// outside -2 to 2 without one) is refused, naming the range.
func TestLoRAsTakeTheirLibraryStrength(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := library.Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if err := library.Import(t.Context(), db, []library.Entry{{Kind: "loras", ID: "slider", Name: "Slider", Data: []byte(`{"strength":0.6,"strengthRange":[-1,1]}`)}}); err != nil {
		t.Fatal(err)
	}
	s := services{plugin.Services{Store: db}}
	zero, half, over := 0.0, 0.5, 1.5
	args := generateArgs{Kind: "video", LoRAs: []loraArgument{{"off", &zero}, {"soft", &half}, {"full", nil}, {"slider", nil}}}
	settings, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, queue.Capabilities{})
	if want := []store.LoRA{{Name: "soft", Strength: 0.5}, {Name: "full", Strength: 1}, {Name: "slider", Strength: 0.6}}; err != nil || !reflect.DeepEqual(settings.LoRAs, want) {
		t.Fatalf("LoRAs %+v, %v; want %+v", settings.LoRAs, err, want)
	}
	args.LoRAs = []loraArgument{{"slider", &over}}
	if _, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, queue.Capabilities{}); err == nil || !strings.Contains(err.Error(), "use a strength from -1 to 1 for slider") {
		t.Fatalf("a strength outside the record's range: %v", err)
	}
	// Reuse's settings name LoRAs the same way, over the item's other settings.
	var reused reuseSettings
	if err := json.Unmarshal([]byte(`{"steps":4,"loras":[{"name":"slider"},{"name":"off","strength":0}]}`), &reused); err != nil {
		t.Fatal(err)
	}
	known, _ := library.LoadLoRAs(t.Context(), db)
	if named, err := loras(known, reused.LoRAs); err != nil || !reflect.DeepEqual(named, []store.LoRA{{Name: "slider", Strength: 0.6}}) || *reused.Steps != 4 {
		t.Fatalf("reuse's LoRAs %+v, %v", named, err)
	}
	over = 3
	args = generateArgs{Kind: "video", Settings: store.Settings{LoRAs: []store.LoRA{{Name: "soft", Strength: over}}}}
	if _, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, queue.Capabilities{}); err == nil {
		t.Fatal("a strength past 2 was accepted")
	}
}

func TestModelIDReadsAnUnambiguousName(t *testing.T) {
	entries := []modelEntry{{ID: "flux-3", name: "Flux 3"}, {ID: "twin-a", name: "Twin"}, {ID: "twin-b", name: "Twin"}}
	entries = append(entries, modelEntry{ID: "trio-a", name: "Trio"}, modelEntry{ID: "trio-b", name: "Trio", state: "resident"}, modelEntry{ID: "duo-a", name: "Duo"}, modelEntry{ID: "duo-b", name: "Duo", DefaultFor: []string{"image"}})
	// A name several share is the account's default, else a loaded one, else the first.
	for model, want := range map[string]string{"flux-3": "flux-3", "flux 3": "flux-3", "FLUX.3": "flux-3", "flux": "flux-3", "Twin": "twin-a", "trio": "trio-b", "duo": "duo-b", "unknown": "unknown"} {
		if got := modelID(entries, model); got != want {
			t.Errorf("%q resolved to %q, want %q", model, got, want)
		}
	}
}

func TestUnknownModelsSuggestsListedOnes(t *testing.T) {
	entries := []modelEntry{{ID: "kromafine-iq8r", name: "Kromafine"}, {ID: "kromafine-turbo", name: "Kromafine"}, {ID: "flux-3", name: "Flux 3"}}
	err := unknownModels(queue.ErrUnknownModel, entries, "image", []string{"kromafine", "flux-3"})
	if !strings.Contains(err.Error(), `"kromafine"; did you mean kromafine-iq8r or kromafine-turbo?`) || strings.Contains(err.Error(), `"flux-3"`) {
		t.Fatalf("unknown model error: %v", err)
	}
}

func TestFitLoRAsNamesAModelPassedAsALoRA(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	s := services{plugin.Services{Radiance: radiance.New(upstream.URL, "")}}
	err := s.fitLoRAs(t.Context(), radiancefake.ImageModel, []store.LoRA{{Name: radiancefake.VideoModel, Strength: 1}, {Name: "fixture", Strength: 1}})
	if err == nil || !strings.Contains(err.Error(), radiancefake.VideoModel+" is a model, not a LoRA") || !strings.Contains(err.Error(), "did you mean "+radiancefake.Adapter) {
		t.Fatalf("misnamed LoRAs: %v", err)
	}
}

func TestGenerateRefusesLoRAsThatDontFitTogether(t *testing.T) {
	ctx := t.Context()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	s := services{plugin.Services{Radiance: radiance.New(upstream.URL, "")}}
	loras := []store.LoRA{{Name: radiancefake.Adapter, Strength: 1}}
	for i := range 4 {
		name := fmt.Sprintf("fixture-extra-%d", i)
		if _, err := s.Radiance.SetAdapter(ctx, name, "/fixture/"+name+".safetensors", true); err != nil {
			t.Fatal(err)
		}
		loras = append(loras, store.LoRA{Name: name, Strength: 1})
	}
	if err := s.fitLoRAs(ctx, radiancefake.ImageModel, loras[:4]); err != nil {
		t.Fatalf("four LoRAs within the slots were refused: %v", err)
	}
	if err := s.fitLoRAs(ctx, radiancefake.ImageModel, loras); err == nil || !strings.Contains(err.Error(), "together") {
		t.Fatalf("five LoRAs past the slots weren't refused: %v", err)
	}
}

func TestCloudAllowanceSpeaksUpWhenLowOrFallenBack(t *testing.T) {
	if note := cloudAllowance(2, 10, false); note != "" {
		t.Errorf("plenty left, got %q", note)
	}
	if note := cloudAllowance(8, 10, false); !strings.Contains(note, "2 of today's 10") {
		t.Errorf("low allowance, got %q", note)
	}
	if note := cloudAllowance(10, 10, true); !strings.Contains(note, "0 of today's 10") || !strings.Contains(note, "switched to a local model") {
		t.Errorf("fallen back, got %q", note)
	}
	if note := cloudAllowance(3, 0, false); note != "" {
		t.Errorf("no limit, got %q", note)
	}
	if note := cloudAllowance(3, 0, true); strings.Contains(note, "of today's") || !strings.Contains(note, "switched to a local model") {
		t.Errorf("fallen back without a limit, got %q", note)
	}
}

// A model no job has finished on yet, like one just added, comes after any that one has.
func TestFirstFitPrefersAProvenModel(t *testing.T) {
	fresh, proven, loaded := modelEntry{ID: "fresh"}, modelEntry{ID: "proven"}, modelEntry{ID: "loaded", state: "resident"}
	for _, c := range []struct {
		models []modelEntry
		proven map[string]bool
		want   string
	}{
		{[]modelEntry{fresh, proven}, map[string]bool{"proven": true}, "proven"},
		{[]modelEntry{fresh, proven, loaded}, map[string]bool{"proven": true, "loaded": true}, "loaded"},
		{[]modelEntry{fresh, loaded}, nil, "loaded"},
		{[]modelEntry{fresh, proven}, nil, "fresh"},
	} {
		if got, _ := firstFit(c.models, c.proven); got != c.want {
			t.Errorf("firstFit(%v, %v) = %q, want %q", c.models, c.proven, got, c.want)
		}
	}
	if _, ok := firstFit(nil, nil); ok {
		t.Error("no model fits nothing")
	}
}

func TestPromptProblemSpotsInstructionsAndLists(t *testing.T) {
	for prompt, bad := range map[string]bool{
		"Create two cats on a sofa, warm evening light": false,
		"A gallery wall with three photos of the sea":   false,
		"generate 5 images of a red fox in snow":        true,
		"Make me three more pictures like this":         true,
		"four variations of this scene: a red fox":      true,
		`["a red fox", "a grey owl"]`:                   true,
	} {
		if problem := promptProblem([]string{prompt}); (problem != "") != bad {
			t.Errorf("promptProblem(%q) = %q", prompt, problem)
		}
	}
}

func TestRequestSettingsDropsWhatTheCardDoesNotTake(t *testing.T) {
	args := generateArgs{Kind: "image", NegativePrompt: "fog", Steps: 30}
	settings, dropped, err := services{}.requestSettings(t.Context(), args, "turbo", queue.Capabilities{Kind: "image", FixedSteps: 8})
	if err != nil || settings.Negative != "" || settings.Steps != nil || len(dropped) != 2 || !strings.Contains(dropped[1], "always runs 8") {
		t.Fatalf("settings %+v, dropped %v, %v", settings, dropped, err)
	}
	// A card Studio hasn't read drops nothing.
	if settings, dropped, _ := (services{}).requestSettings(t.Context(), args, "new", queue.Capabilities{}); settings.Negative != "fog" || len(dropped) != 0 {
		t.Fatalf("settings %+v, dropped %v", settings, dropped)
	}
}
