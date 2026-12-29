package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/prompts"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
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

// TestSizesKeepToTheModelsFewestPixels checks a model that makes only about four megapixels: every
// shape takes them, and a resolution or size under them is refused with what to ask for instead.
func TestSizesKeepToTheModelsFewestPixels(t *testing.T) {
	card := queue.Capabilities{Kind: "image", Speed: store.SpeedFast, DefaultSize: "2048x2048", MinPixels: 2048 * 2048, MaxPixels: 2048 * 2048, SizeMultiple: 32}
	for _, c := range []struct {
		args generateArgs
		want string
	}{
		{generateArgs{Aspect: "2:3"}, "1664x2496"},
		{generateArgs{Aspect: "2:3", Resolution: "2K"}, "1664x2496"},
		{generateArgs{Size: "1664x2496"}, "1664x2496"},
		{generateArgs{Size: "2048x2048"}, "2048x2048"},
		{generateArgs{}, "2048x2048"},
	} {
		c.args.Kind = "image"
		settings, _, err := services{}.requestSettings(t.Context(), c.args, "floor", card)
		if err != nil {
			t.Errorf("%+v: %v", c.args, err)
		} else if got := draftSize(c.args, settings, card); got != c.want {
			t.Errorf("%+v is made at %s, want %s", c.args, got, c.want)
		}
	}
	for _, c := range []struct {
		args generateArgs
		says string
	}{
		{generateArgs{Resolution: "1k"}, "choose 2K, or leave"},
		{generateArgs{Resolution: "1K", Aspect: "2:3"}, "choose 2K, or leave"},
		{generateArgs{Size: "832x1248"}, "at least 1664x2496"},
	} {
		c.args.Kind = "image"
		if _, _, err := (services{}).requestSettings(t.Context(), c.args, "floor", card); !errors.Is(err, plugin.ErrToolArguments) || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%+v: %v", c.args, err)
		}
	}
	// One whose card states a default under its fewest pixels, and one no tier fits between its limits.
	if got, err := sizeFor(generateArgs{Kind: "image", Aspect: "2:3"}, queue.Capabilities{DefaultSize: "1024x1024", MinPixels: 1536 * 1536}); err != nil || got != "1264x1872" {
		t.Errorf("a small default gave %s, %v", got, err)
	}
	if _, err := sizeFor(generateArgs{Kind: "image", Resolution: "2K"}, queue.Capabilities{MinPixels: 1_500_000, MaxPixels: 2_000_000}); err == nil || !strings.Contains(err.Error(), "natively; leave resolution out") {
		t.Errorf("a model between tiers: %v", err)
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
	zero, half, over, far := 0.0, 0.5, 1.5, 2.5
	args := generateArgs{Kind: "video", LoRAs: []LoRAArgument{{"off", &zero}, {"soft", &half}, {"full", nil}, {"slider", nil}}}
	settings, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, queue.Capabilities{})
	if want := []store.LoRA{{Name: "soft", Strength: 0.5}, {Name: "full", Strength: 1}, {Name: "slider", Strength: 0.6}}; err != nil || !reflect.DeepEqual(settings.LoRAs, want) {
		t.Fatalf("LoRAs %+v, %v; want %+v", settings.LoRAs, err, want)
	}
	// One refusal names every LoRA out of range.
	args.LoRAs = []LoRAArgument{{"slider", &over}, {"full", &far}}
	if _, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, queue.Capabilities{}); err == nil || !strings.Contains(err.Error(), "use a strength from -1 to 1 for slider, from -2 to 2 for full") {
		t.Fatalf("strengths outside their ranges: %v", err)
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

// TestCharacterCardsRunAsWritten checks that an MCP client can send every card's prompt as it is.
func TestCharacterCardsRunAsWritten(t *testing.T) {
	for _, card := range prompts.Cards.Cards {
		if problem := promptProblem([]string{prompts.Cards.Keep + " " + card.Prompt}); problem != "" {
			t.Errorf("%s: %s", card.Role, problem)
		}
	}
}

func TestToolsHideInactiveFeatures(t *testing.T) {
	bare := Studio(plugin.Services{SingleUser: true, Enabled: func(string) bool { return false }})
	for _, absent := range []string{"accounts", "delete_account", "delete_benchmark"} {
		if _, ok := bare[absent]; ok {
			t.Errorf("single-user without benchmarks offered %s", absent)
		}
	}
	for name, needle := range map[string]string{
		"control_queue": "run_locally",
		"maintenance":   "run_benchmark",
	} {
		if strings.Contains(string(bare[name].InputSchema), needle) {
			t.Errorf("%s schema leaked %q while its feature was off", name, needle)
		}
	}
	// The assistant is part of every Studio, so its arguments are always offered.
	for name, needle := range map[string]string{"set_preferences": "enhance", "set_settings": "imageCount", "generate": "enhance_add_ons", "reuse": "enhance"} {
		if !strings.Contains(string(bare[name].InputSchema), needle) {
			t.Errorf("%s schema left out %q", name, needle)
		}
	}
	if strings.Contains(string(bare["control_queue"].InputSchema), "pause_dream") {
		t.Error("control_queue offered pause_dream while Dream was off")
	}
	full := Studio(plugin.Services{
		Enabled: func(string) bool { return true },
		Admin: &plugin.Admin{
			Benchmarks:  func(context.Context, store.Account, plugin.BenchmarkQuery) (any, error) { return nil, nil },
			CheckUpdate: func(context.Context, store.Account, plugin.None) (any, error) { return nil, nil },
		},
	})
	if !strings.Contains(full["maintenance"].Description, "update") {
		t.Errorf("maintenance description omitted updates when updater is available: %q", full["maintenance"].Description)
	}
	if !full["delete_benchmark"].MCPOnly || !full["delete_benchmark"].Destructive {
		t.Errorf("delete_benchmark should be destructive and MCP-only: %+v", full["delete_benchmark"])
	}
	if strings.Contains(bare["models"].Description, "cloud") || strings.Contains(string(bare["maintenance"].InputSchema), "cloud") {
		t.Error("schemas mentioned cloud while the cloud plugin was off")
	}
	multi := Studio(plugin.Services{Enabled: func(string) bool { return false }})
	for _, forbidden := range []string{"cloudModels", "dream"} {
		if strings.Contains(string(multi["accounts"].InputSchema), forbidden) {
			t.Errorf("accounts features enum leaked %q while its plugin was off", forbidden)
		}
	}
}

// Characters' pictures fill the room a model's card leaves after the request's own references.
func TestCharacterPicturesFitTheModel(t *testing.T) {
	video := queue.Capabilities{Kind: "video", StartFrame: true, VideoReferences: 2}
	both := video
	both.KeyframesWithRefs = true
	for name, test := range map[string]struct {
		kind string
		own  []store.Reference
		card queue.Capabilities
		want []store.Reference
	}{
		"editor":              {"image", []store.Reference{{ID: 9}}, queue.Capabilities{Kind: "image", Edit: true, References: 2}, []store.Reference{{ID: 9}, {ID: 1}}},
		"no editor":           {"image", nil, queue.Capabilities{Kind: "image"}, nil},
		"own picture":         {"image", []store.Reference{{ID: 1}}, queue.Capabilities{Kind: "image", References: 4}, []store.Reference{{ID: 1}, {ID: 2}, {ID: 3}}},
		"video":               {"video", nil, video, []store.Reference{{ID: 1, Role: "reference"}, {ID: 2, Role: "reference"}}},
		"video from a frame":  {"video", []store.Reference{{ID: 9}}, video, []store.Reference{{ID: 9}}},
		"frame & references":  {"video", []store.Reference{{ID: 9, Role: "start"}}, both, []store.Reference{{ID: 9, Role: "start"}, {ID: 1, Role: "reference"}, {ID: 2, Role: "reference"}}},
		"video, frames alone": {"video", nil, queue.Capabilities{Kind: "video", StartFrame: true}, nil},
	} {
		if got := withPictures(test.kind, test.own, []int64{1, 2, 3}, test.card); !slices.Equal(got, test.want) {
			t.Errorf("%s: %+v, want %+v", name, got, test.want)
		}
	}
}
