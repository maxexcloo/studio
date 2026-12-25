package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAskChangeRewritesRelativePhrases(t *testing.T) {
	replies := []string{`{"prompt":"a clown with a bigger mouth"}`, `{"prompt":"a clown with a wide, full-lipped mouth"}`}
	var asked [][]radiance.ChatMessage
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(asked)-1]}, nil
	}, func(string, any) {})
	draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: actionRecreate, Prompt: "a clown with a mouth", Change: "Bigger mouth"}, queue.Capabilities{Kind: "image"})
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

// A change whose words make the prompt refused never reaches a writer, which could leave them out.
func TestARefusedChangeIsNeverWritten(t *testing.T) {
	s, a, asked := replying(t, `{"prompt":"a woman in lingerie"}`)
	a.Access.Features["promptAssistant"] = true
	_, err := s.assist(t.Context(), a, assistantInput{Action: "ask-change", Model: "cloud/talker", GenerationModel: "flux", Prompt: "a woman in lingerie", Change: "make her a teen"})
	if !errors.Is(err, safety.ErrRefused) || len(*asked) != 0 {
		t.Fatalf("%v after %d writes", err, len(*asked))
	}
	// A writer's patch or variations that combine with the source lineage to cross the line are refused too.
	var source int64
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','a.png',64,64,0,'image/png','a teen in a classroom','flux',1) RETURNING id`, a.ID).Scan(&source)
	}); err != nil {
		t.Fatal(err)
	}
	_, err = s.writeTrailStep(t.Context(), a, trailStepInput{
		Trail: "trail:1", Model: "cloud/talker", BasePrompt: "a portrait", Change: "wearing lingerie",
		Job: trailJob{Kind: "image", Model: "flux", Request: store.JobInput{Settings: store.Settings{References: []store.Reference{{ID: source}}}}},
	})
	if !errors.Is(err, safety.ErrRefused) || len(*asked) != 0 {
		t.Fatalf("trail lineage: %v after %d writes", err, len(*asked))
	}
	server := httptest.NewServer(radiancefake.New())
	t.Cleanup(server.Close)
	withCatalogue := func(reply string) (*service, store.Account) {
		s, a, _ := replying(t, reply)
		s.Radiance = radiance.New(server.URL, "key")
		a.Access.Models = []string{radiancefake.ImageModel}
		a.Access.Features["promptAssistant"], a.Access.Features["uncensoredModels"] = true, true
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(t.Context(), `CREATE TABLE IF NOT EXISTS library_items(owner_id INTEGER, kind TEXT, id TEXT, name TEXT, notes TEXT, data TEXT, reviewed_at INTEGER, updated_at INTEGER)`)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return s, a
	}
	s2, a2 := withCatalogue(`{"prompt":"a teen in lingerie"}`)
	if _, err := s2.assist(t.Context(), a2, assistantInput{Action: "ask-change", Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Mode: actionRecreate, Prompt: "a portrait", Change: "change outfit"}); !errors.Is(err, safety.ErrRefused) {
		t.Fatalf("written patch: %v", err)
	}
	s3, a3 := withCatalogue(`{"variations":["a teen in lingerie","a woman in a red coat"]}`)
	draft, err := s3.assist(t.Context(), a3, assistantInput{Action: "vary", Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: "a portrait", Change: "outfits"})
	if err != nil || !slices.Equal(draft.Variations, []string{"a woman in a red coat"}) {
		t.Fatalf("filtered variations: %+v, %v", draft.Variations, err)
	}
}

func TestIterateWriterChangesThePromptInPlace(t *testing.T) {
	s, a, asked := replying(t, `{"prompt":"a poster with a bold headline across the top, smaller text"}`,
		`{"prompt":"a poster with a small, neat headline in one corner","seed":3}`)
	draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", GenerationModel: "flux", Mode: actionRecreate,
		Prompt: "a poster with a bold headline across the top", Change: "smaller text", Settings: map[string]json.RawMessage{"seed": json.RawMessage("1")}},
		queue.Capabilities{Kind: "image"})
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

func TestCopiedComparativeAllowsWordsThatBelong(t *testing.T) {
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

// replying is a chat service whose writer gives each reply in turn, and the messages it was asked with.
func replying(t *testing.T, replies ...string) (*service, store.Account, *[][]radiance.ChatMessage) {
	asked := &[][]radiance.ChatMessage{}
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		*asked = append(*asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(*asked)-1]}, nil
	}, func(string, any) {})
	return s, a, asked
}

func TestVaryWritesDistinctPrompts(t *testing.T) {
	for name, c := range map[string]struct{ change, user, instruction string }{
		"direction": {"outfits", "outfits", "Vary only what the person names"},
		"blank":     {" ", "Surprise me", "creative direction"},
	} {
		t.Run(name, func(t *testing.T) {
			s, a, asked := replying(t, `{"variations":["a woman in a red coat"," A woman in a red coat ","","a woman in a linen suit"]}`)
			draft, err := s.vary(t.Context(), a, assistantInput{Model: "cloud/talker", Prompt: "a woman", Change: c.change}, queue.Capabilities{Kind: "image"})
			if err != nil {
				t.Fatal(err)
			}
			if want := []string{"a woman in a red coat", "a woman in a linen suit"}; !slices.Equal(draft.Variations, want) {
				t.Fatalf("variations = %q", draft.Variations)
			}
			messages := (*asked)[0]
			if messages[1].Content != c.user || !strings.Contains(messages[0].Content, c.instruction) || !strings.Contains(messages[0].Content, "Write 4,") {
				t.Fatalf("asked with %+v", messages)
			}
		})
	}
}

func TestVaryTurnsAwayPromptsThatAskForAVariation(t *testing.T) {
	s, a, asked := replying(t, `{"variations":["a woman wearing a random outfit","a woman in a different outfit"]}`,
		`{"variations":["a woman in a red coat","a woman in a linen suit"]}`)
	draft, err := s.vary(t.Context(), a, assistantInput{Model: "cloud/talker", Prompt: "a woman", Change: "random outfit"}, queue.Capabilities{Kind: "image"})
	if err != nil || len(draft.Variations) != 2 {
		t.Fatalf("draft = %+v %v", draft, err)
	}
	if len(*asked) != 2 || !strings.Contains((*asked)[1][len((*asked)[1])-1].Content, `outfit"`) {
		t.Fatalf("the copied phrase was not sent back once: %+v", *asked)
	}
}

func TestAskChangeVariesOnlyWhenAsked(t *testing.T) {
	ask := func(change, reply string) assistantDraft {
		s, a, _ := replying(t, reply)
		draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: actionRecreate, Prompt: "a woman", Change: change, Variants: 4}, queue.Capabilities{Kind: "image"})
		if err != nil {
			t.Fatal(err)
		}
		return draft
	}
	varied := ask("vary outfits", `{"variations":["a woman in a red coat","a woman in a linen suit"],"prompt":"a woman","seed":7}`)
	if len(varied.Variations) != 2 || varied.Patch["prompt"] != nil || string(varied.Patch["seed"]) != "7" || len(varied.Ignored) > 0 {
		t.Fatalf("vary outfits gave %+v", varied)
	}
	single := ask("add sunglasses", `{"prompt":"a woman in sunglasses","variations":[]}`)
	if len(single.Variations) > 0 || string(single.Patch["prompt"]) != `"a woman in sunglasses"` || len(single.Ignored) > 0 {
		t.Fatalf("add sunglasses gave %+v", single)
	}
}

func TestVariationsDropNearDuplicates(t *testing.T) {
	base := "a woman standing on a pier at dusk"
	got, problem := variations("", base, []string{
		base + " in a navy wool peacoat", base + " wearing a navy wool peacoat", base + " in a yellow raincoat with rubber boots",
	})
	if problem != "" || !slices.Equal(got, []string{base + " in a navy wool peacoat", base + " in a yellow raincoat with rubber boots"}) {
		t.Fatalf("variations = %q, %q", got, problem)
	}
}

func TestVariationCount(t *testing.T) {
	for n, want := range map[int]int{0: 4, 1: 4, 2: 2, 8: 8, 20: 8} {
		if got := variationCount(n); got != want {
			t.Errorf("%d gave %d, want %d", n, got, want)
		}
	}
}

func TestMenuTextKeepsShortCleanBriefs(t *testing.T) {
	got := steps([]nextStep{{
		Label:   "Golden Dusk",
		Brief:   "Warm backlit harbour glow across wet cobblestones and harbour mist",
		Request: "Relight the harbour in warm dusk light.",
	}})
	if len(got) != 1 || len([]rune(got[0].Brief)) > 34 || strings.HasSuffix(got[0].Brief, "harbo") {
		t.Fatalf("unexpected brief trim: %+v", got)
	}
}

func TestItemOriginContextReadsSourceChatAndSetTitle(t *testing.T) {
	s, a, _ := replying(t)
	ctx := t.Context()
	conv := Conversation{ID: "conv-1", Turn: "t1"}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,instructions,updated_at)
			VALUES (?,?,?,'cloud/talker','idle','','t1',?,1)`, conv.ID, a.ID, "Culture Shock Series", "Candid slice-of-life film feel."); err != nil {
			return err
		}
		for _, m := range []radiance.ChatMessage{
			{Role: "user", Content: "Start a series of candid slice-of-life scenes in Tokyo"},
			{Role: "assistant", Content: "Setting up natural candid hotel and street scenes."},
			{Role: "user", Content: "Round 2 in a neon arcade"},
			{Role: "user", Content: "Round 3 in a busy Tokyo hotel lobby"},
		} {
			if _, err := appendMessages(ctx, tx, conv, Message{ChatMessage: m}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	got := s.combineContext(ctx, a.ID, store.Media{
		Origin:    "chat",
		OriginRef: conv.ID,
		SetTitle:  "Round 3 Hotel Lobby",
	}, "Keep it lively.")
	for _, want := range []string{
		"Round 3 Hotel Lobby",
		"Culture Shock Series",
		"Candid slice-of-life film feel.",
		"Opening chat request: Start a series of candid slice-of-life scenes in Tokyo",
		"Round 3 in a busy Tokyo hotel lobby",
		"Setting up natural candid hotel and street scenes.",
		"Keep it lively.",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("combineContext missing %q:\n%s", want, got)
		}
	}
}

func TestPreloadNextStepsWarmsSavedCacheOnMediaCreated(t *testing.T) {
	s, a, _ := replying(t)
	s.Connected = func(int64) bool { return true }
	s.preloadSem = make(chan struct{}, 2)
	s.Assistant = &radiance.Assistant{
		Model: "cloud/talker",
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			if strings.Contains(messages[0].Content, `"motion"`) {
				return `{"motion":[{"approach":"action","label":"Step Through","brief":"Pushes open door","request":"She pushes the door open and steps outside."}]}`, nil
			}
			return `{"steps":[{"label":"Warm Dusk","brief":"Golden low sun","request":"Relight the scene in warm golden dusk light."}]}`, nil
		},
	}
	item := store.Media{ID: 42, Kind: "image", Origin: "chat", Prompt: "A woman standing by a revolving glass door"}
	s.preloadNextSteps(a.ID, item)
	s.wg.Wait()
	draft, ok := s.saved.get(savedKey{account: a.ID, media: item.ID, mode: actionAnimate})
	if !ok || len(draft.Motion) == 0 || len(draft.Steps) != 0 {
		t.Fatalf("only the Animate menu's ideas should be preloaded: ok=%v draft=%+v", ok, draft)
	}
	for _, mode := range []changeAction{"", actionEdit, actionRecreate} {
		if _, ok := s.saved.get(savedKey{account: a.ID, media: item.ID, mode: mode}); ok {
			t.Fatalf("mode %q preloaded though no menu shows it yet", mode)
		}
	}
}
