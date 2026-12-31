package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestAskChangeRewritesRelativePhrases(t *testing.T) {
	t.Parallel()
	replies := []string{`{"prompt":"a clown with a bigger mouth"}`, `{"prompt":"a clown with a wide, full-lipped mouth"}`}
	var asked [][]radiance.ChatMessage
	s, a := testService(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(asked)-1]}, nil
	})
	draft, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", Mode: ActionRecreate, Prompt: "a clown with a mouth", Change: "Bigger mouth"}, nil, capability.Set{Kind: "image"})
	if err != nil {
		t.Fatal(err)
	}
	if len(asked) != 2 || !strings.Contains(asked[1][len(asked[1])-1].Content, `"bigger mouth"`) {
		t.Fatalf("the copied phrase was not sent back once: %+v", asked)
	}
	if got := string(draft.Patch["prompt"]); got != `"a clown with a wide, full-lipped mouth"` {
		t.Fatalf("prompt = %s", got)
	}
}

func TestIterateWriterChangesThePromptInPlace(t *testing.T) {
	t.Parallel()
	s, a, asked := replying(t, `{"prompt":"a poster with a bold headline across the top, smaller text"}`,
		`{"prompt":"a poster with a small, neat headline in one corner","seed":3}`)
	draft, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: "flux", Mode: ActionRecreate,
		Prompt: "a poster with a bold headline across the top", Change: "smaller text", Settings: map[string]json.RawMessage{"seed": json.RawMessage("1")}},
		nil, capability.Set{Kind: "image"})
	if err != nil {
		t.Fatal(err)
	}
	first := (*asked)[0]
	for _, want := range []string{prompts.InPlace, prompts.Craft, "model flux", `"prompt":"a poster with a bold headline across the top"`, prompts.AmericanEnglish} {
		if !strings.Contains(first[0].Content, want) {
			t.Errorf("the writer wasn't told %q:\n%s", want, first[0].Content)
		}
	}
	if first[1].Content != "smaller text" {
		t.Errorf("the change should be the user message: %q", first[1].Content)
	}
	// A prompt that appends the request's words beside the old ones goes back once.
	if len(*asked) != 2 || !strings.Contains((*asked)[1][len((*asked)[1])-1].Content, `"smaller text"`) {
		t.Fatalf("the appended phrase was not sent back: %+v", *asked)
	}
	if got := string(draft.Patch["prompt"]); got != `"a poster with a small, neat headline in one corner"` || string(draft.Patch["seed"]) != "3" {
		t.Fatalf("patch = %s", draft.Patch)
	}
}

// An edit is an instruction for a model that sees the picture, a recreation a whole prompt, and both
// are written to the model's guide.
func TestEditAndRecreateAreWrittenInTheirOwnFormFromTheGuide(t *testing.T) {
	t.Parallel()
	const reply = `{"prompt":"Change the coat to navy wool.","summary":"Streetwear: a navy coat"}`
	s, a, asked := replying(t, reply, reply, reply)
	guide := `{"instruction":"Write plainly.\n\nImages. Describe it in one paragraph.\n\nEdits. Call the picture image 1.\n\nVideos. Name the camera move."}`
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'guides','flux','Flux','',?,0,1)`, guide); err != nil {
			return err
		}
		return tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,settings)
			VALUES (?,'image','x',1,1,0,'image/png','a woman in a red coat','other',0,'{}') RETURNING id`, a.ID).Scan(new(int64))
	}); err != nil {
		t.Fatal(err)
	}
	ask := func(mode ChangeAction, media int64) string {
		t.Helper()
		if _, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: "flux", Mode: mode, MediaID: media,
			Prompt: "a woman in a red coat", Change: "navy coat"}, nil, capability.Set{Kind: "image"}); err != nil {
			t.Fatal(err)
		}
		return (*asked)[len(*asked)-1][0].Content
	}
	edit, recreate := ask(ActionEdit, 0), ask(ActionRecreate, 0)
	for name, text := range map[string]string{"edit": edit, "recreate": recreate} {
		if !strings.Contains(text, "Write plainly.\n\nImages. Describe it in one paragraph.\n\nEdits. Call the picture image 1.\n\nVideos. Name the camera move.") {
			t.Errorf("%s was not given the guide whole:\n%s", name, text)
		}
	}
	if !strings.Contains(edit, prompts.Edit) || strings.Contains(edit, prompts.InPlace) || !strings.Contains(edit, "This prompt is for an edit of a picture") {
		t.Errorf("an edit should be an instruction:\n%s", edit)
	}
	if strings.Contains(recreate, prompts.Edit) || !strings.Contains(recreate, prompts.InPlace) || !strings.Contains(recreate, "This prompt is for a new picture") {
		t.Errorf("a recreation should be a whole prompt:\n%s", recreate)
	}
	if moved := ask(ActionRecreate, 1); !strings.Contains(moved, prompts.NewForm) || strings.Contains(moved, prompts.InPlace) {
		t.Errorf("a recreation on another model should be rewritten in its form:\n%s", moved)
	}
}

func TestTheWriterIsToldTheShapeATemplateSets(t *testing.T) {
	t.Parallel()
	const reply = `{"prompt":"A mirror selfie."}`
	s, a, asked := replying(t, reply, reply, reply)
	selfie, err := templates.Find(t.Context(), nil, a, "change", "change:mirror-selfie")
	if err != nil {
		t.Fatal(err)
	}
	ask := func(mode ChangeAction, template templates.Template) (Draft, string) {
		t.Helper()
		draft, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", Mode: mode, Prompt: "a woman",
			Settings: map[string]json.RawMessage{"size": json.RawMessage(`"1536x1024"`)}, Change: "Change it.", template: template}, nil, capability.Set{Kind: "image"})
		if err != nil {
			t.Fatal(err)
		}
		return draft, (*asked)[len(*asked)-1][0].Content
	}
	const told = "The result is a "
	if draft, text := ask(ActionRecreate, selfie); draft.Size == "" || !strings.Contains(text, told+"vertical 9:16 picture") {
		t.Errorf("a recreation should be written for the shape it is made at, %q:\n%s", draft.Size, text)
	}
	// An edit, and a template without a shape, keep the picture's own.
	if draft, text := ask(ActionEdit, selfie); draft.Size != "" || strings.Contains(text, told) {
		t.Errorf("an edit was told a shape, %q:\n%s", draft.Size, text)
	}
	if draft, text := ask(ActionRecreate, templates.Template{}); draft.Size != "" || strings.Contains(text, told) {
		t.Errorf("a change without a shape was told one, %q:\n%s", draft.Size, text)
	}
}

// Left to choose how to carry a change out, the writer is told an edit suits any that keeps the composition, its light
// with it, and recreating one that needs another.
func TestAChangeOfLightIsAnEdit(t *testing.T) {
	t.Parallel()
	s, a, asked := replying(t, `{"action":"edit","prompt":"the pier at dusk"}`)
	draft, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", Prompt: "a pier", Change: "make it dusk"}, nil, capability.Set{Kind: "image", Edit: true})
	if err != nil || draft.Action != ActionEdit {
		t.Fatalf("%+v %v", draft, err)
	}
	system := (*asked)[0][0].Content
	_, edit, _ := strings.Cut(system, "\n- edit: ")
	edit, recreate, _ := strings.Cut(edit, "\n- recreate: ")
	recreate, _, _ = strings.Cut(recreate, "\n")
	if !strings.Contains(edit, "wherever the composition stays, for its light, weather and style") || !strings.Contains(recreate, "for a new composition, pose or framing") {
		t.Errorf("edit is offered as %q and recreate as %q", edit, recreate)
	}
}

func TestCopiedComparativeAllowsWordsThatBelong(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ change, before, after, want string }{
		{"make it  Darker sky", "a field", "a field under a darker sky", "darker sky"},
		{"longer hair", "a woman, longer hair, red dress", "a woman, longer hair past the waist, red dress", ""},
		{`a sign saying "more tea"`, "a cafe", `a cafe with a sign reading "more tea"`, ""},
		{"taller tree", "a tree", "a towering tree", ""},
	} {
		if got := copiedComparative(c.change, c.before, c.after); got != c.want {
			t.Errorf("%q gave %q, want %q", c.change, got, c.want)
		}
	}
}

// anything is a check of an account whose Taste never includes nothing.
func anything(string) string { return "" }

func TestVaryWritesDistinctPrompts(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct{ change, asked, goal string }{
		"direction": {"outfits", "The request: outfits", "for what the person names"},
		"blank":     {" ", "The request: (none", "in a direction of its own"},
	} {
		t.Run(name, func(t *testing.T) {
			s, a, asked := compiling(t, []string{"a red coat", "a linen suit", "a scarlet coat"}, func(idea string) string {
				return "a woman in " + strings.Replace(idea, "scarlet", "red", 1)
			})
			draft, err := s.vary(t.Context(), a, Input{Model: "cloud/talker", Prompt: "a woman", Change: c.change}, nil, capability.Set{Kind: "image"}, nil)
			if err != nil {
				t.Fatal(err)
			}
			// The third says the first again, so it is left out and its history says so.
			if want := []string{"a woman in a red coat", "a woman in a linen suit"}; !slices.Equal(draft.Variations, want) {
				t.Fatalf("variations = %q", draft.Variations)
			}
			steps := draft.VariationSteps[0]
			if len(steps) != 2 || steps[0].Step != provenance.StepIdea || steps[0].Prompt != "a red coat" || !strings.Contains(steps[0].Detail, "1 nearly copied another") || steps[1].Step != provenance.StepVaried {
				t.Errorf("steps = %+v", steps)
			}
			messages := asked()[0]
			if !strings.Contains(messages[1].Content, c.asked) || !strings.Contains(messages[1].Content, "The prompt to vary: a woman") || !strings.Contains(messages[0].Content, c.goal) || !strings.Contains(messages[0].Content, "Name 12 ideas") {
				t.Fatalf("asked with %+v", messages)
			}
		})
	}
}

func TestVaryTurnsAwayPromptsThatAskForAVariation(t *testing.T) {
	t.Parallel()
	tries := map[string]int{}
	s, a, asked := compiling(t, []string{"a red coat", "a linen suit"}, func(idea string) string {
		idea, _, _ = strings.Cut(idea, "\n")
		if tries[idea]++; tries[idea] == 1 {
			return "a woman in a different outfit"
		}
		return "a woman in " + idea
	})
	draft, err := s.vary(t.Context(), a, Input{Model: "cloud/talker", Prompt: "a woman", Change: "random outfit", Variants: 2}, nil, capability.Set{Kind: "image"}, nil)
	if err != nil || !slices.Equal(draft.Variations, []string{"a woman in a red coat", "a woman in a linen suit"}) {
		t.Fatalf("draft = %+v %v", draft, err)
	}
	calls := asked()
	if last := calls[len(calls)-1]; !strings.Contains(last[len(last)-1].Content, `outfit"`) {
		t.Fatalf("the copied phrase was not sent back: %+v", last)
	}
}

// A change that asks to vary has each variation written from an idea of its own, beside the settings it
// also changed.
func TestAskChangeVariesOnlyWhenAsked(t *testing.T) {
	t.Parallel()
	ask := func(mode ChangeAction, change, reply string) (Draft, [][]radiance.ChatMessage) {
		s, a, asked := replying(t, reply)
		draft, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", Mode: mode, Prompt: "a woman", Change: change, Variants: 4}, nil, capability.Set{Kind: "image"})
		if err != nil {
			t.Fatal(err)
		}
		return draft, *asked
	}
	for _, mode := range []ChangeAction{ActionRecreate, ActionEdit} {
		varied, asked := ask(mode, "vary outfits", `{"vary":true,"prompt":"a woman","seed":7}`)
		if len(varied.Variations) != 4 || len(varied.VariationSteps) != 4 || varied.VariationSteps[0][0].Step != provenance.StepIdea || varied.Patch["prompt"] != nil || string(varied.Patch["seed"]) != "7" || len(varied.Ignored) > 0 {
			t.Fatalf("%s: vary outfits gave %+v", mode, varied)
		}
		if !strings.Contains(asked[1][1].Content, "The request: vary outfits") || strings.Contains(asked[2][0].Content, prompts.Edit) != (mode == ActionEdit) {
			t.Errorf("%s: asked for ideas with %+v", mode, asked[1:3])
		}
		single, _ := ask(mode, "add sunglasses", `{"prompt":"a woman in sunglasses","vary":false}`)
		if len(single.Variations) > 0 || string(single.Patch["prompt"]) != `"a woman in sunglasses"` || len(single.Ignored) > 0 {
			t.Fatalf("%s: add sunglasses gave %+v", mode, single)
		}
	}
}

func TestVariationCount(t *testing.T) {
	t.Parallel()
	for n, want := range map[int]int{0: 4, 1: 4, 2: 2, 8: 8, 20: 8} {
		if got := variationCount(n); got != want {
			t.Errorf("%d gave %d, want %d", n, got, want)
		}
	}
}

func TestMenuTextKeepsShortCleanBriefs(t *testing.T) {
	t.Parallel()
	got := steps([]NextStep{{
		Label:   "Golden Dusk",
		Brief:   "Warm backlit harbour glow across wet cobblestones and harbour mist",
		Request: "Relight the harbour in warm dusk light.",
	}}, anything)
	if len(got) != 1 || len([]rune(got[0].Brief)) > 34 || strings.HasSuffix(got[0].Brief, "harbo") {
		t.Fatalf("unexpected brief trim: %+v", got)
	}
}

func TestPreloadNextStepsWarmsSavedCacheOnMediaCreated(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	s.Connected = func(int64) bool { return true }
	s.Assistant = &choosing.Assistant{
		Model: "cloud/talker",
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			if strings.Contains(messages[0].Content, `"motion"`) {
				return `{"motion":[{"label":"Step Through","brief":"Pushes open door","beats":["She pushes the door open.","A gust sweeps leaves inside."],"camera":"The camera follows her out."}]}`, nil
			}
			return `{"steps":[{"label":"Warm Dusk","brief":"Golden low sun","request":"Relight the scene in warm golden dusk light."}]}`, nil
		},
	}
	item := items.Media{ID: 42, Kind: "image", Origin: "chat", Prompt: "A woman standing by a revolving glass door"}
	s.PreloadNextSteps(a.ID, item)
	s.wg.Wait()
	draft, ok := s.saved.get(savedKey{account: a.ID, media: item.ID, mode: ActionAnimate})
	if !ok || len(draft.Motion) == 0 || len(draft.Steps) != 0 {
		t.Fatalf("only the Animate menu's ideas should be preloaded: ok=%v draft=%+v", ok, draft)
	}
	for _, mode := range []ChangeAction{"", ActionEdit, ActionRecreate} {
		if _, ok := s.saved.get(savedKey{account: a.ID, media: item.ID, mode: mode}); ok {
			t.Fatalf("mode %q preloaded though no menu shows it yet", mode)
		}
	}
}

func TestVaryAppliesWritingTaste(t *testing.T) {
	t.Parallel()
	s, a, asked := compiling(t, []string{"a neon sign", "a red coat", "a linen suit"}, func(idea string) string { return "a woman in " + idea })
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "neon", Never: true}}}}}})
	draft, err := s.vary(t.Context(), a, Input{Model: "cloud/talker", Prompt: "a woman", Change: "outfits", Variants: 2}, nil, capability.Set{Kind: "image"}, nil)
	if err != nil || !slices.Equal(draft.Variations, []string{"a woman in a red coat", "a woman in a linen suit"}) || strings.Contains(asked()[0][0].Content, "neon") {
		t.Fatalf("vary should leave out what Taste never includes, without naming it: %+v %v", draft, err)
	}
}

func TestSuggestedLoRAsAreNamedByTheLibrary(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t, `{"loras":[{"name":"`+radiancefake.Adapter+`","strength":0.8,"reason":"It suits."}]}`)
	offerLoRA(t, s)
	a.Access.Features["loras"] = true
	draft, err := s.suggestLoRAs(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: "a lantern"})
	if err != nil || len(draft.LoRAs) != 1 || draft.LoRAs[0].Name != radiancefake.Adapter || draft.LoRAs[0].Title != "Soft Glow" {
		t.Fatalf("suggested %+v %v", draft.LoRAs, err)
	}
}
