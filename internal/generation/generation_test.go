package generation

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/llm/prompts"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func isInvalid(err error) bool {
	_, ok := errors.AsType[Invalid](err)
	return ok
}

func TestSizeForKeepsWithinTheCard(t *testing.T) {
	for _, c := range []struct {
		args Request
		card capability.Set
		want string
	}{
		{Request{Kind: "video", Aspect: "16:9", Resolution: "720p"}, capability.Set{}, "1280x720"},
		// A card's pixel limit caps a video's named resolution, and its multiple divides each side.
		{Request{Kind: "video", Resolution: "1080p"}, capability.Set{MaxPixels: 1280 * 720, SizeMultiple: 64}, "1280x704"},
		// An aspect takes the card's default canvas, as a model made for 2048x2048 breaks well
		// below it, else about a megapixel.
		{Request{Kind: "image", Aspect: "1:1"}, capability.Set{DefaultSize: "2048x2048"}, "2048x2048"},
		{Request{Kind: "image", Aspect: "16:9"}, capability.Set{DefaultSize: "1408x1408"}, "1872x1056"},
		// Assistants also write an aspect as a word or a fraction.
		{Request{Kind: "image", Aspect: "16/9"}, capability.Set{}, "1360x768"},
		{Request{Kind: "image", Aspect: "Portrait"}, capability.Set{}, "832x1248"},
		{Request{Kind: "image", Aspect: "wide"}, capability.Set{}, "1248x832"},
		{Request{Kind: "image", Aspect: "square"}, capability.Set{DefaultSize: "1728x1152"}, "1408x1408"},
		// An image tier is the canvas the model makes natively.
		{Request{Kind: "image", Resolution: "1K"}, capability.Set{}, "1024x1024"},
		{Request{Kind: "image", Aspect: "16:9", Resolution: "2k"}, capability.Set{MaxPixels: 2048 * 2048}, "2720x1536"},
	} {
		got, err := sizeFor(c.args, c.card)
		if err != nil || got != c.want {
			t.Errorf("sizeFor(%+v, %+v) = %s, %v; want %s", c.args, c.card, got, err, c.want)
		}
	}
	if _, err := sizeFor(Request{Kind: "image", Resolution: "4K"}, capability.Set{}); err == nil {
		t.Error("an image resolution beyond the card's canvas was accepted")
	}
	if _, err := sizeFor(Request{Kind: "image", Resolution: "2K"}, capability.Set{MaxPixels: 1536 * 1536}); err == nil || !strings.Contains(err.Error(), "choose 1K") {
		t.Errorf("a tier the model doesn't make natively: %v", err)
	}
}

// TestSizesKeepToTheModelsFewestPixels checks a model that makes only about four megapixels: every
// shape takes them, and a resolution or size under them is refused with what to ask for instead.
func TestSizesKeepToTheModelsFewestPixels(t *testing.T) {
	card := capability.Set{Kind: "image", Speed: settings.SpeedFast, DefaultSize: "2048x2048", MinPixels: 2048 * 2048, MaxPixels: 2048 * 2048, SizeMultiple: 32}
	for _, c := range []struct {
		args Request
		want string
	}{
		{Request{Aspect: "2:3"}, "1664x2496"},
		{Request{Aspect: "2:3", Resolution: "2K"}, "1664x2496"},
		{Request{Size: "1664x2496"}, "1664x2496"},
		{Request{Size: "2048x2048"}, "2048x2048"},
		{Request{}, "2048x2048"},
	} {
		c.args.Kind = "image"
		settings, _, err := Service{}.requestSettings(t.Context(), c.args, "floor", card)
		if err != nil {
			t.Errorf("%+v: %v", c.args, err)
		} else if got := draftSize(c.args, settings, card); got != c.want {
			t.Errorf("%+v is made at %s, want %s", c.args, got, c.want)
		}
	}
	for _, c := range []struct {
		args Request
		says string
	}{
		{Request{Resolution: "1k"}, "choose 2K, or leave"},
		{Request{Resolution: "1K", Aspect: "2:3"}, "choose 2K, or leave"},
		{Request{Size: "832x1248"}, "at least 1664x2496"},
	} {
		c.args.Kind = "image"
		if _, _, err := (Service{}).requestSettings(t.Context(), c.args, "floor", card); !isInvalid(err) || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%+v: %v", c.args, err)
		}
	}
	// One whose card states a default under its fewest pixels, and one no tier fits between its limits.
	if got, err := sizeFor(Request{Kind: "image", Aspect: "2:3"}, capability.Set{DefaultSize: "1024x1024", MinPixels: 1536 * 1536}); err != nil || got != "1264x1872" {
		t.Errorf("a small default gave %s, %v", got, err)
	}
	if _, err := sizeFor(Request{Kind: "image", Resolution: "2K"}, capability.Set{MinPixels: 1_500_000, MaxPixels: 2_000_000}); err == nil || !strings.Contains(err.Error(), "natively; leave resolution out") {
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
	if err := records.Import(t.Context(), db, []records.Entry{{Kind: "loras", ID: "slider", Name: "Slider", Data: []byte(`{"strength":0.6,"strengthRange":[-1,1]}`)}}); err != nil {
		t.Fatal(err)
	}
	s := Service{Services: plugin.Services{Store: db}}
	zero, half, over, far := 0.0, 0.5, 1.5, 2.5
	args := Request{Kind: "video", LoRAs: []AskedLoRA{{"off", &zero}, {"soft", &half}, {"full", nil}, {"slider", nil}}}
	settings, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, capability.Set{})
	if want := []provenance.LoRA{{Name: "soft", Strength: 0.5}, {Name: "full", Strength: 1}, {Name: "slider", Strength: 0.6}}; err != nil || !reflect.DeepEqual(settings.LoRAs, want) {
		t.Fatalf("LoRAs %+v, %v; want %+v", settings.LoRAs, err, want)
	}
	// One refusal names every LoRA out of range.
	args.LoRAs = []AskedLoRA{{"slider", &over}, {"full", &far}}
	if _, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, capability.Set{}); err == nil || !strings.Contains(err.Error(), "use a strength from -1 to 1 for slider, from -2 to 2 for full") {
		t.Fatalf("strengths outside their ranges: %v", err)
	}
	// Reuse's settings name LoRAs the same way, over the item's other settings.
	var reused ReuseSettings
	if err := json.Unmarshal([]byte(`{"steps":4,"loras":[{"name":"slider"},{"name":"off","strength":0}]}`), &reused); err != nil {
		t.Fatal(err)
	}
	known, _ := libraryloras.Load(t.Context(), db)
	if named, err := loras(known, reused.LoRAs); err != nil || !reflect.DeepEqual(named, []provenance.LoRA{{Name: "slider", Strength: 0.6}}) || *reused.Steps != 4 {
		t.Fatalf("reuse's LoRAs %+v, %v", named, err)
	}
	over = 3
	args = Request{Kind: "video", Settings: provenance.Settings{LoRAs: []provenance.LoRA{{Name: "soft", Strength: over}}}}
	if _, _, err := s.requestSettings(t.Context(), args, radiancefake.VideoModel, capability.Set{}); err == nil {
		t.Fatal("a strength past 2 was accepted")
	}
}

func TestModelIDReadsAnUnambiguousName(t *testing.T) {
	entries := []ModelEntry{{ID: "flux-3", name: "Flux 3"}, {ID: "twin-a", name: "Twin"}, {ID: "twin-b", name: "Twin"}}
	entries = append(entries, ModelEntry{ID: "trio-a", name: "Trio"}, ModelEntry{ID: "trio-b", name: "Trio", state: "resident"}, ModelEntry{ID: "duo-a", name: "Duo"}, ModelEntry{ID: "duo-b", name: "Duo", DefaultFor: []string{"image"}})
	// A name several share is the account's default, else a loaded one, else the first.
	for model, want := range map[string]string{"flux-3": "flux-3", "flux 3": "flux-3", "FLUX.3": "flux-3", "flux": "flux-3", "Twin": "twin-a", "trio": "trio-b", "duo": "duo-b", "unknown": "unknown"} {
		if got := modelID(entries, model); got != want {
			t.Errorf("%q resolved to %q, want %q", model, got, want)
		}
	}
}

func TestUnknownModelsSuggestsListedOnes(t *testing.T) {
	entries := []ModelEntry{{ID: "kromafine-iq8r", name: "Kromafine"}, {ID: "kromafine-turbo", name: "Kromafine"}, {ID: "flux-3", name: "Flux 3"}}
	err := unknownModels(failures.ErrUnknownModel, entries, "image", []string{"kromafine", "flux-3"})
	if !strings.Contains(err.Error(), `"kromafine"; did you mean kromafine-iq8r or kromafine-turbo?`) || strings.Contains(err.Error(), `"flux-3"`) {
		t.Fatalf("unknown model error: %v", err)
	}
}

func TestFitLoRAsNamesAModelPassedAsALoRA(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	s := Service{Services: plugin.Services{Radiance: radiance.New(upstream.URL, "")}}
	err := s.fitLoRAs(t.Context(), radiancefake.ImageModel, []provenance.LoRA{{Name: radiancefake.VideoModel, Strength: 1}, {Name: "fixture", Strength: 1}})
	if err == nil || !strings.Contains(err.Error(), radiancefake.VideoModel+" is a model, not a LoRA") || !strings.Contains(err.Error(), "did you mean "+radiancefake.Adapter) {
		t.Fatalf("misnamed LoRAs: %v", err)
	}
}

func TestGenerateRefusesLoRAsThatDontFitTogether(t *testing.T) {
	ctx := t.Context()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	s := Service{Services: plugin.Services{Radiance: radiance.New(upstream.URL, "")}}
	loras := []provenance.LoRA{{Name: radiancefake.Adapter, Strength: 1}}
	for i := range 4 {
		name := fmt.Sprintf("fixture-extra-%d", i)
		if _, err := s.Radiance.SetAdapter(ctx, name, "/fixture/"+name+".safetensors", true); err != nil {
			t.Fatal(err)
		}
		loras = append(loras, provenance.LoRA{Name: name, Strength: 1})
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
	fresh, proven, loaded := ModelEntry{ID: "fresh"}, ModelEntry{ID: "proven"}, ModelEntry{ID: "loaded", state: "resident"}
	for _, c := range []struct {
		models []ModelEntry
		proven map[string]bool
		want   string
	}{
		{[]ModelEntry{fresh, proven}, map[string]bool{"proven": true}, "proven"},
		{[]ModelEntry{fresh, proven, loaded}, map[string]bool{"proven": true, "loaded": true}, "loaded"},
		{[]ModelEntry{fresh, loaded}, nil, "loaded"},
		{[]ModelEntry{fresh, proven}, nil, "fresh"},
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
	args := Request{Kind: "image", NegativePrompt: "fog", Steps: 30}
	settings, dropped, err := Service{}.requestSettings(t.Context(), args, "turbo", capability.Set{Kind: "image", FixedSteps: 8})
	if err != nil || settings.Negative != "" || settings.Steps != nil || len(dropped) != 2 || !strings.Contains(dropped[1], "always runs 8") {
		t.Fatalf("settings %+v, dropped %v, %v", settings, dropped, err)
	}
	// A card Studio hasn't read drops nothing.
	if settings, dropped, _ := (Service{}).requestSettings(t.Context(), args, "new", capability.Set{}); settings.Negative != "fog" || len(dropped) != 0 {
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

// Characters' pictures fill the room a model's card leaves after the request's own references.
func TestCharacterPicturesFitTheModel(t *testing.T) {
	video := capability.Set{Kind: "video", StartFrame: true, VideoReferences: 2}
	both := video
	both.KeyframesWithRefs = true
	for name, test := range map[string]struct {
		kind string
		own  []provenance.Reference
		card capability.Set
		want []provenance.Reference
	}{
		"editor":              {"image", []provenance.Reference{{ID: 9}}, capability.Set{Kind: "image", Edit: true, References: 2}, []provenance.Reference{{ID: 9}, {ID: 1}}},
		"no editor":           {"image", nil, capability.Set{Kind: "image"}, nil},
		"own picture":         {"image", []provenance.Reference{{ID: 1}}, capability.Set{Kind: "image", References: 4}, []provenance.Reference{{ID: 1}, {ID: 2}, {ID: 3}}},
		"video":               {"video", nil, video, []provenance.Reference{{ID: 1, Role: "reference"}, {ID: 2, Role: "reference"}}},
		"video from a frame":  {"video", []provenance.Reference{{ID: 9}}, video, []provenance.Reference{{ID: 9}}},
		"frame & references":  {"video", []provenance.Reference{{ID: 9, Role: "start"}}, both, []provenance.Reference{{ID: 9, Role: "start"}, {ID: 1, Role: "reference"}, {ID: 2, Role: "reference"}}},
		"video, frames alone": {"video", nil, capability.Set{Kind: "video", StartFrame: true}, nil},
	} {
		if got := withPictures(test.kind, test.own, []int64{1, 2, 3}, test.card); !slices.Equal(got, test.want) {
			t.Errorf("%s: %+v, want %+v", name, got, test.want)
		}
	}
}

// A still says how many of its characters' pictures its model had no room for; a clip starts from one of them.
func TestCharacterPicturesLeftOutAreSaid(t *testing.T) {
	asked := provenance.PromptHistory{{Step: provenance.StepAsked, Prompt: "Mara waves", Negative: "blur"}}
	for name, test := range map[string]struct {
		kind string
		took []provenance.Reference
		want string
	}{
		"no room":  {"image", nil, "2 of 2 character pictures left out, as the model takes no more"},
		"some":     {"image", []provenance.Reference{{ID: 1}}, "1 of 2 character pictures left out, as the model takes no more"},
		"all":      {"image", []provenance.Reference{{ID: 1}, {ID: 2}}, ""},
		"a clip's": {"video", nil, ""},
	} {
		got := besidePictures(asked, test.kind, test.took, []int64{1, 2})
		if last := got[len(got)-1]; last.Detail != test.want || last.Prompt != "Mara waves" || last.Negative != "blur" {
			t.Errorf("%s: ends with %+v, want %q", name, last, test.want)
		}
	}
}
