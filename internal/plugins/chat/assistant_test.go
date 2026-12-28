package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAskChangeRewritesRelativePhrases(t *testing.T) {
	t.Parallel()
	replies := []string{`{"prompt":"a clown with a bigger mouth"}`, `{"prompt":"a clown with a wide, full-lipped mouth"}`}
	var asked [][]radiance.ChatMessage
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(asked)-1]}, nil
	}, func(string, any) {})
	draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: actionRecreate, Prompt: "a clown with a mouth", Change: "Bigger mouth"}, nil, queue.Capabilities{Kind: "image"})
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
	draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", GenerationModel: "flux", Mode: actionRecreate,
		Prompt: "a poster with a bold headline across the top", Change: "smaller text", Settings: map[string]json.RawMessage{"seed": json.RawMessage("1")}},
		nil, queue.Capabilities{Kind: "image"})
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
	ask := func(mode changeAction, media int64) string {
		t.Helper()
		if _, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", GenerationModel: "flux", Mode: mode, MediaID: media,
			Prompt: "a woman in a red coat", Change: "navy coat"}, nil, queue.Capabilities{Kind: "image"}); err != nil {
			t.Fatal(err)
		}
		return (*asked)[len(*asked)-1][0].Content
	}
	edit, recreate := ask(actionEdit, 0), ask(actionRecreate, 0)
	for name, text := range map[string]string{"edit": edit, "recreate": recreate} {
		if !strings.Contains(text, "Write plainly.") || strings.Contains(text, "Name the camera move.") {
			t.Errorf("%s was not given its own part of the guide:\n%s", name, text)
		}
	}
	if !strings.Contains(edit, prompts.Edit) || strings.Contains(edit, prompts.InPlace) || !strings.Contains(edit, "Call the picture image 1.") {
		t.Errorf("an edit should be an instruction:\n%s", edit)
	}
	if strings.Contains(recreate, prompts.Edit) || !strings.Contains(recreate, prompts.InPlace) {
		t.Errorf("a recreation should be a whole prompt:\n%s", recreate)
	}
	if moved := ask(actionRecreate, 1); !strings.Contains(moved, prompts.NewForm) || strings.Contains(moved, prompts.InPlace) {
		t.Errorf("a recreation on another model should be rewritten in its form:\n%s", moved)
	}
}

func TestTheWriterIsToldTheShapeATemplateSets(t *testing.T) {
	t.Parallel()
	const reply = `{"prompt":"A mirror selfie."}`
	s, a, asked := replying(t, reply, reply, reply)
	selfie, err := library.FindTemplate(t.Context(), nil, a, "change", "change:mirror-selfie")
	if err != nil {
		t.Fatal(err)
	}
	ask := func(mode changeAction, template library.Template) (assistantDraft, string) {
		t.Helper()
		draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: mode, Prompt: "a woman",
			Settings: map[string]json.RawMessage{"size": json.RawMessage(`"1536x1024"`)}, Change: "Change it.", template: template}, nil, queue.Capabilities{Kind: "image"})
		if err != nil {
			t.Fatal(err)
		}
		return draft, (*asked)[len(*asked)-1][0].Content
	}
	const told = "The result is a "
	if draft, text := ask(actionRecreate, selfie); draft.Size == "" || !strings.Contains(text, told+"vertical 9:16 picture") {
		t.Errorf("a recreation should be written for the shape it is made at, %q:\n%s", draft.Size, text)
	}
	// An edit, and a template without a shape, keep the picture's own.
	if draft, text := ask(actionEdit, selfie); draft.Size != "" || strings.Contains(text, told) {
		t.Errorf("an edit was told a shape, %q:\n%s", draft.Size, text)
	}
	if draft, text := ask(actionRecreate, library.Template{}); draft.Size != "" || strings.Contains(text, told) {
		t.Errorf("a change without a shape was told one, %q:\n%s", draft.Size, text)
	}
}

func TestPickForMeNamesItsChoiceInTheSummary(t *testing.T) {
	t.Parallel()
	const reply = `{"prompt":"Dress them in layered streetwear.","summary":"Streetwear: layers and trainers"}`
	s, a, _ := replying(t, reply, reply)
	for pick, want := range map[bool]string{true: "Streetwear: layers and trainers", false: ""} {
		draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: actionEdit, Prompt: "a woman", Change: "Choose one.",
			template: library.Template{Pick: pick}}, nil, queue.Capabilities{Kind: "image"})
		if err != nil || draft.Summary != want || draft.Patch["summary"] != nil {
			t.Fatalf("pick %v: %+v %v", pick, draft, err)
		}
	}
}

func TestRecreateSuggestionsGoWhereAnEditCannot(t *testing.T) {
	t.Parallel()
	for seed := range uint64(50) {
		away := 0
		text := directions(rand.New(rand.NewPCG(seed, 0)), actionRecreate)
		for _, d := range changeDirections {
			if !d.inPlace && strings.Contains(text, d.text) {
				away++
			}
		}
		if away < freshDirections {
			t.Fatalf("only %d of the drawn kinds leave the picture:\n%s", away, text)
		}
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

// replying is a chat service whose writer gives each reply in turn, and the messages it was asked with.
func replying(t *testing.T, replies ...string) (*service, store.Account, *[][]radiance.ChatMessage) {
	asked := &[][]radiance.ChatMessage{}
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		*asked = append(*asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(*asked)-1]}, nil
	}, func(string, any) {})
	return s, a, asked
}

// anything is a check of an account whose Taste never includes nothing.
func anything(string) string { return "" }

func TestVaryWritesDistinctPrompts(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
	ask := func(change, reply string) assistantDraft {
		s, a, _ := replying(t, reply)
		draft, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", Mode: actionRecreate, Prompt: "a woman", Change: change, Variants: 4}, nil, queue.Capabilities{Kind: "image"})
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
	t.Parallel()
	base := "a woman standing on a pier at dusk"
	got, problem := variations("", base, []string{
		base + " in a navy wool peacoat", base + " wearing a navy wool peacoat", base + " in a yellow raincoat with rubber boots",
	}, anything)
	if problem != "" || !slices.Equal(got, []string{base + " in a navy wool peacoat", base + " in a yellow raincoat with rubber boots"}) {
		t.Fatalf("variations = %q, %q", got, problem)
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
	got := steps([]nextStep{{
		Label:   "Golden Dusk",
		Brief:   "Warm backlit harbour glow across wet cobblestones and harbour mist",
		Request: "Relight the harbour in warm dusk light.",
	}}, anything)
	if len(got) != 1 || len([]rune(got[0].Brief)) > 34 || strings.HasSuffix(got[0].Brief, "harbo") {
		t.Fatalf("unexpected brief trim: %+v", got)
	}
}

func TestItemOriginContextReadsSourceChatAndSetTitle(t *testing.T) {
	t.Parallel()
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
	s.Chats = &plugin.Chats{Origin: s.chatOrigin}
	got := s.combineContext(ctx, a.ID, store.Media{
		ID:        99,
		Origin:    "chat",
		OriginRef: conv.ID,
		SetTitle:  "Round 3 Hotel Lobby",
	}, "Keep it lively.")
	for _, want := range []string{
		"Round 3 Hotel Lobby",
		"Culture Shock Series",
		"Candid slice-of-life film feel.",
		"User request in chat: Start a series of candid slice-of-life scenes in Tokyo",
		"Round 3 in a busy Tokyo hotel lobby",
		"Setting up natural candid hotel and street scenes.",
		"Keep it lively.",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("combineContext missing %q:\n%s", want, got)
		}
	}
}

// A picture brings the requests that led to it and the reply that made it, not the chat's latest.
func TestChatOriginReadsTheTurnsThatMadeAPicture(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	ctx := t.Context()
	var made, edited store.Media
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var asked, retried int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','m','{}','failed',0,0) RETURNING id`, a.ID).Scan(&asked); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,retry_of)
			VALUES (?,'image','m','{}','done',0,0,?) RETURNING id`, a.ID, asked).Scan(&retried); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id)
			VALUES (?,'image','x',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, retried).Scan(&made.ID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id)
			VALUES (?,'image','y',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, made.ID).Scan(&edited.ID); err != nil {
			return err
		}
		for _, turn := range []struct {
			id       string
			messages []radiance.ChatMessage
		}{
			{"t1", []radiance.ChatMessage{{Role: "user", Content: "Harbours at dawn"}, {Role: "assistant", Content: "Harbours it is."}}},
			{"t2", []radiance.ChatMessage{{Role: "user", Content: "Add a red boat"}, {Role: "assistant"},
				{Role: "tool", Content: fmt.Sprintf(`{"jobs":[{"id":%d,"status":"queued"}]}`, asked)}, {Role: "assistant", Content: "Queued the red boat."}}},
			{"t3", []radiance.ChatMessage{{Role: "user", Content: "Now a desert"}, {Role: "assistant", Content: "Queued a desert."}}},
		} {
			for _, m := range turn.messages {
				if _, err := appendMessages(ctx, tx, Conversation{ID: "c", Turn: turn.id}, Message{ChatMessage: m}); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, item := range []store.Media{made, edited} {
		item.Origin, item.OriginRef = "chat", "c"
		got := strings.Join(s.chatOrigin(ctx, a.ID, item, item), "\n")
		want := "Source chat: Talk\nUser request in chat: Harbours at dawn\nUser request in chat: Add a red boat\nAssistant context in chat: Queued the red boat."
		if got != want {
			t.Errorf("the picture's context = %q, want %q", got, want)
		}
	}
}

func TestPreloadNextStepsWarmsSavedCacheOnMediaCreated(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	s.Connected = func(int64) bool { return true }
	s.preloadSem = make(chan struct{}, 2)
	s.Assistant = &radiance.Assistant{
		Model: "cloud/talker",
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			if strings.Contains(messages[0].Content, `"motion"`) {
				return `{"motion":[{"approach":"action","label":"Step Through","brief":"Pushes open door","beats":["She pushes the door open.","A gust sweeps leaves inside."],"camera":"The camera follows her out."}]}`, nil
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

func TestVaryAppliesWritingTasteAndTitleUsesAustralianEnglishOnly(t *testing.T) {
	t.Parallel()
	s, a, asked := replying(t, `{"variations":["a woman in a red coat","a woman in a linen suit"]}`)
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Taste = &plugin.Taste{Steering: func(context.Context, int64, string) (taste.Steering, error) {
		return taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "neon", Never: true}}}}, nil
	}}
	if _, err := s.vary(t.Context(), a, assistantInput{Model: "cloud/talker", Prompt: "a woman", Change: "outfits"}, queue.Capabilities{Kind: "image"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains((*asked)[0][0].Content, "neon") {
		t.Fatalf("vary did not receive Taste steering: %s", (*asked)[0][0].Content)
	}
	var titleSystem string
	s.Assistant = &radiance.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
		titleSystem = messages[0].Content
		return `{"title":"Harbour Sunset"}`, nil
	}}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := appendMessages(t.Context(), tx, Conversation{ID: "c", Turn: "t"}, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Harbour sunset"}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s.title(t.Context(), a, Conversation{ID: "c", Model: "cloud/talker"}, "Queued it.")
	if strings.Contains(titleSystem, prompts.AmericanEnglish) {
		t.Fatalf("title system prompt contradicted Australian English with American English: %s", titleSystem)
	}
}
