package writer

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestWriterPromptIsBoundedAndTakesTurns(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("a quiet harbour at dawn ", 60)
	w := Writing{Kind: "image", Model: "image-model", LoRAs: []string{"ink"}, Liked: []taste.Liked{{Prompt: long, Caption: "A harbour in mist"}},
		Aim: "a new concept", Far: true,
		Steering: []string{"What they like: boats"}, Disliked: []string{"Clowns"},
		Project: &wire.Project{Name: "Harbours", Brief: wire.Brief{Description: "Working harbours", Avoid: "cars"}}}
	for range ideas.RecentIdeas {
		w.Recent = append(w.Recent, long)
	}
	messages := w.Fresh(accounts.Account{}, strings.Repeat("g", 10)).Messages("")
	system, user := messages[0].Content, messages[1].Content
	for _, want := range []string{"image model image-model", "American English", "gggggggggg"} {
		if !strings.Contains(system, want) {
			t.Errorf("the instruction should include %q:\n%s", want, system)
		}
	}
	// A writer told of a studio, with nothing else to go on, drew one in every idea.
	if strings.Contains(system, "studio") {
		t.Errorf("the instruction should set no scene of its own:\n%s", system)
	}
	for _, want := range []string{"What they like: boats", "This idea explores a new concept.", "Project brief (Harbours):", "- Avoid: cars",
		"its brief comes first", "go well outside", "Loaded LoRAs, each to be used by its own guide:\n- ink", "What each loaded LoRA changes stays clearly visible."} {
		if !strings.Contains(user, want) {
			t.Errorf("the writer should be given %q:\n%s", want, user)
		}
	}
	for _, recent := range []string{"Clowns", "a quiet harbour"} {
		if strings.Contains(user, recent) {
			t.Errorf("the writer shouldn't be shown %q, as it copies what it is shown:\n%s", recent, user)
		}
	}
	// Whoever names the idea is asked for the same, and it is chosen apart from what they passed on.
	named := w.Fresh(accounts.Account{}, "guide").Brief(ideas.Brief{})
	for _, want := range []string{"This idea explores a new concept.", "its brief comes first", "go well outside"} {
		if !strings.Contains(named.Goal, want) {
			t.Errorf("the idea should be asked for %q: %s", want, named.Goal)
		}
	}
	if !slices.Contains(named.Beside, "Clowns") || !strings.Contains(named.Context, "Working harbours") || !slices.Equal(named.Likes, []string{"A harbour in mist"}) {
		t.Errorf("the idea should have the brief, likes and what was passed on: %+v", named)
	}
	if w.Project = nil; !strings.Contains(w.Fresh(accounts.Account{}, "").Messages("")[1].Content, "Explore fresh ground") {
		t.Error("an idea outside a project should choose a new subject")
	}
	w.Basis = long
	built := w.Fresh(accounts.Account{}, "").Messages("")
	if !strings.Contains(built[1].Content, "Build on the liked prompt marked as the basis") || strings.Contains(built[1].Content, "Explore fresh ground") ||
		!strings.Contains(built[1].Content, "- Basis: a quiet harbour") || !strings.Contains(built[1].Content, "Rendered: A harbour in mist") {
		t.Errorf("a taste idea should build on its liked prompt, shown with its caption:\n%s\n%s", built[0].Content, built[1].Content)
	}
	// Ideas for one model share their whole instruction, and other models all but its end, so the
	// providers' prefix caches hold it.
	other := w
	other.Basis = ""
	if built[0].Content != other.Fresh(accounts.Account{}, "").Messages("")[0].Content {
		t.Error("ideas for one model should share the instruction")
	}
	other.Model = "other-model"
	if shared, _, _ := strings.Cut(built[0].Content, "image-model"); !strings.HasPrefix(other.Fresh(accounts.Account{}, "").Messages("")[0].Content, shared) || len(shared) < 1000 {
		t.Error("ideas for different models should share the instruction up to the model")
	}
	w.Basis, w.Kind = "", "video"
	if video := w.Fresh(accounts.Account{}, "guide").Messages("")[0].Content; !strings.Contains(video, "the medium and look their taste favors") || !strings.Contains(video, "never a photograph") ||
		!strings.Contains(video, "only for what it can show and move") {
		t.Errorf("a video idea's opening scene should follow their taste, without the model's format:\n%s", video)
	}
	if n := strings.Count(built[1].Content, "\n- Basis: ") + strings.Count(built[1].Content, "\n- a quiet harbour"); n != 1 {
		t.Errorf("the writer should see the like it builds on and no other, not %d", n)
	}
	for line := range strings.SplitSeq(user, "\n") {
		if len([]rune(line)) > 600+2 {
			t.Fatalf("every line should be bounded: %d runes", len([]rune(line)))
		}
	}
}

func TestWriterRejectsExclusionsAndRepeats(t *testing.T) {
	t.Parallel()
	w := Writing{Excluded: []string{"Clown"}, Recent: []string{"A red boat drifts through fog at dawn, gulls circling the mast."}, Liked: []taste.Liked{{Prompt: "A cat on a windowsill, watching rain run down the glass at dusk"}}}
	for prompt, want := range map[string]string{
		"":                       "no usable prompt",
		"A sad clown at a fair.": `"Clown"`,
		"a red boat drifts through fog at dawn; gulls circling the mast!":             "repeated",
		"A cat on a windowsill, watching rain run down the glass at dusk.":            "copied",
		"A cat on a windowsill, watching rain run down the glass while a dog sleeps.": "",
		"A red boat drifts through fog at dawn while a ferry passes.":                 "repeated",
		"A lighthouse keeper repairs a lamp in a storm.":                              "",
		"integrated_multimodal_description: A keeper climbs a tower.":                 "format",
		"[Shot 1] A keeper climbs a lighthouse tower at night.":                       "format",
	} {
		if got := w.Fresh(accounts.Account{}, "").Problem(prompt); want == "" && got != "" || want != "" && !strings.Contains(got, want) {
			t.Errorf("%q: problem %q, want %q", prompt, got, want)
		}
	}
}

// The prompt is written from the named idea least like recent work and what they passed on, none that
// Taste rules out, and the writer is told of neither.
func TestWriteIdeaTakesTheIdeaLeastLikeRecentWork(t *testing.T) {
	t.Parallel()
	const keeper, clown, baker, potter = "a keeper climbs a lighthouse stair", "a clown naps on a tram", "a baker dusts loaves in a cellar", "a potter shapes a bowl in a barn"
	for name, test := range map[string]struct {
		w        Writing
		concepts []string
		want     string
	}{
		"the strongest":     {Writing{}, []string{keeper, baker}, keeper},
		"made lately":       {Writing{Recent: []string{"A keeper climbs a lighthouse stair by lamplight"}}, []string{keeper, baker}, baker},
		"passed on lately":  {Writing{Disliked: []string{"Lighthouse Keeper"}}, []string{keeper, baker}, baker},
		"never included":    {Writing{Excluded: []string{"clown"}, Recent: []string{"A keeper climbs a lighthouse stair by lamplight"}}, []string{clown, " ", keeper}, keeper},
		"disliked words":    {Writing{Avoided: []string{"clown"}}, []string{clown, baker}, baker},
		"named by a brief":  {Writing{Avoided: []string{"clown"}, Project: &wire.Project{Brief: wire.Brief{Description: "a clown's day"}}}, []string{clown, baker}, clown},
		"none left to take": {Writing{Excluded: []string{"clown"}}, []string{clown}, ""},
	} {
		services, a, _ := dreamtest.FakeChat(t, "resident", "")
		s := New(&core.Service{Services: services})
		var asked []string
		s.Assistant = &choosing.Assistant{Model: "cloud/text", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked = append(asked, messages[1].Content)
			if len(asked) == 1 {
				reply, err := json.Marshal(map[string][]string{"ideas": test.concepts})
				return string(reply), err
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}}
		c := wire.Card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
		test.w.Template, test.w.Kind, test.w.Model = c.Prompt, "image", "m"
		if err := s.WriteIdea(t.Context(), a, &c, test.w); (err != nil) != (test.want == "") || test.want != "" && len(asked) != 2 {
			t.Fatalf("%s: asked %d times: %v", name, len(asked), err)
		}
		if test.want == "" {
			continue
		}
		_, got, _ := strings.Cut(asked[1], "keeping its subject, action and place: ")
		if got, _, _ = strings.Cut(got, "\n"); got != test.want {
			t.Errorf("%s: wrote %q, want %q", name, got, test.want)
		}
	}
}

func TestWriteIdeaRewritesARepeat(t *testing.T) {
	t.Parallel()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A red boat in fog."}`, `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
	s := New(&core.Service{Services: services})
	w := Writing{Template: "A new idea exploring a new concept.", Kind: "video", Model: "video-model",
		Liked: []taste.Liked{{Prompt: "A cat"}}, Recent: []string{"A red boat in fog"}}
	c := wire.Card{Prompt: w.Template, Reason: "Exploring a new concept", Inputs: json.RawMessage(`{"model":"video-model"}`)}
	if err := s.WriteIdea(t.Context(), a, &c, w); err != nil {
		t.Fatal("the writer should report the written idea")
	}
	if want := "A lighthouse keeper repairs a lamp in a storm."; c.Prompt != want {
		t.Fatalf("the written idea should replace the template:\n%q", c.Prompt)
	}
	if len(*sent) != 2 || !strings.Contains((*sent)[1], "You repeated a recent idea.") {
		t.Fatalf("a repeated idea should be rewritten once: %v", *sent)
	}
	if !strings.Contains((*sent)[0], `"max_completion_tokens":1500`) || !strings.Contains((*sent)[0], `"temperature":1`) {
		t.Errorf("the writer should sample freely with a capped reply: %s", (*sent)[0])
	}
	if !strings.Contains((*sent)[0], `"reasoning_effort":"none"`) || !strings.Contains((*sent)[0], `"response_format":{"type":"json_object"}`) {
		t.Errorf("the writer should answer without reasoning, in the JSON object its model offers: %s", (*sent)[0])
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.Reason != "Exploring a new concept" || in.Model != "video-model" || len(in.Likes) != 1 {
		t.Errorf("the card should say what the written idea drew on: %q %+v", c.Reason, in)
	}
}

func TestWriteIdeaAsksTheCloudAssistantFirst(t *testing.T) {
	t.Parallel()
	for _, model := range []string{"cloud/text", ""} {
		services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		s := New(&core.Service{Services: services})
		var asked int
		s.Assistant = &choosing.Assistant{Model: model, CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked++
			if reply, ok := ideastest.Reply(messages[0].Content); ok {
				return reply, nil
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}}
		c := wire.Card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		written := s.WriteIdea(t.Context(), a, &c, Writing{Template: c.Prompt, Kind: "image", Model: "m"}) == nil
		if cloud := model != ""; !written || cloud != (asked == 2) || cloud == (len(*sent) == 1) {
			t.Errorf("assistant model %q: written %v, cloud asks %d, local chats %d, prompt %q", model, written, asked, len(*sent), c.Prompt)
		}
	}
}

func TestWriteIdeaUsesTheBackgroundModelWhereTheAccountMayUseIt(t *testing.T) {
	t.Parallel()
	for _, uncensored := range []bool{true, false} {
		services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		s := New(&core.Service{Services: services})
		var used []string
		s.Assistant = &choosing.Assistant{Away: "cloud/writer-uncensored", CloudChat: func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
			used = append(used, model)
			if reply, ok := ideastest.Reply(messages[0].Content); ok {
				return reply, nil
			}
			if !asking.MayUncensor(ctx) {
				t.Errorf("the writer model's refusal should reach its uncensored version")
			}
			if asking.MaxTokens(ctx) != 1500 {
				t.Errorf("the writer model should get the writer's token cap")
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}}
		a.Access.Features = map[string]bool{"uncensoredModels": uncensored}
		c := wire.Card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		written := s.WriteIdea(t.Context(), a, &c, Writing{Template: c.Prompt, Kind: "image", Model: "m"}) == nil
		if !written || uncensored != (len(used) == 2) || uncensored == (len(*sent) == 1) {
			t.Errorf("uncensored access %v: written %v, writer model asks %v, local chats %d", uncensored, written, used, len(*sent))
		}
	}
}

// Studio's Background Text may be a preset, which writes with its setup and, where its model is out,
// with its fallback.
func TestWriteIdeaUsesAPresetAsItsWriter(t *testing.T) {
	t.Parallel()
	for _, out := range []bool{false, true} {
		services, a, sent := dreamtest.FakeChat(t, "cold", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		s := New(&core.Service{Services: services})
		presets := []settings.ChatPreset{{Name: "Helper", Model: "cloud/writer", FallbackModel: "cloud/spare", Instructions: "Favor quiet scenes."}}
		if err := s.Store.Settings.SaveSetting(t.Context(), a.ID, settings.PresetsKey, presets, nil); err != nil {
			t.Fatal(err)
		}
		var used []string
		s.Assistant = &choosing.Assistant{Away: "preset:everyone:Helper", Presets: s.Store.Settings.Preset, CloudChat: func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
			used = append(used, model)
			if _, messages = asking.Prepared(ctx, model, messages); !strings.Contains(messages[0].Content, "Favor quiet scenes.") {
				t.Errorf("%s wrote without the preset's instructions", model)
			}
			if out && model == "cloud/writer" {
				return "", errors.New("out")
			}
			if reply, ok := ideastest.Reply(messages[0].Content); ok {
				return reply, nil
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}}
		c := wire.Card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		err := s.WriteIdea(t.Context(), a, &c, Writing{Template: c.Prompt, Kind: "image", Model: "m"})
		if err != nil || used[0] != "cloud/writer" || slices.Contains(used, "cloud/spare") != out || len(*sent) > 0 || !strings.Contains(c.Prompt, "glassblower") {
			t.Errorf("out %v: %v wrote %q: %v", out, used, c.Prompt, err)
		}
	}
}

// Dream's text model is the same whether or not anyone is here: Background Text, else Text. One on
// Radiance writes only while nobody is here.
func TestDreamWritesWithOneModelHereOrAway(t *testing.T) {
	t.Parallel()
	const reply = `{"prompt":"A glassblower shapes a vase at a furnace."}`
	for _, c := range []struct{ model, away, here, gone string }{
		{"cloud/text", "writer", "", "writer"},
		{"writer", "cloud/away", "cloud/away", "cloud/away"},
		{"writer", "", "", "writer"},
		{"cloud/text", "", "cloud/text", "cloud/text"},
		{"cloud/text", "cloud/away", "cloud/away", "cloud/away"},
		{"", "writer", "", "writer"},
	} {
		for _, unattended := range []bool{false, true} {
			services, a, sent := dreamtest.FakeChat(t, "cold", reply)
			s := New(&core.Service{Services: services})
			var used string
			s.Assistant = &choosing.Assistant{Model: c.model, Away: c.away, Unattended: func(context.Context) bool { return unattended },
				CloudChat: func(_ context.Context, model string, messages []radiance.ChatMessage) (string, error) {
					used = model
					if reply, ok := ideastest.Reply(messages[0].Content); ok {
						return reply, nil
					}
					return reply, nil
				}}
			idea := wire.Card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
			err := s.WriteIdea(t.Context(), a, &idea, Writing{Template: idea.Prompt, Kind: "image", Model: "m"})
			if len(*sent) > 0 {
				used = "writer"
			}
			want := c.here
			if unattended {
				want = c.gone
			}
			if used != want || (err == nil) != (want != "") {
				t.Errorf("%+v, nobody here %v: %q wrote, want %q: %v", c, unattended, used, want, err)
			}
		}
	}
}

func TestWriteIdeaReportsNoIdeaWithoutAUsableReply(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name, state string
		replies     []string
		asked       int
	}{
		{"no resident chat model", "cold", []string{`{"prompt":"A lighthouse."}`}, 0},
		{"two unusable replies", "resident", []string{"Sorry, I can't.", `{"prompt":"A clown."}`}, 2},
	} {
		services, a, sent := dreamtest.FakeChat(t, test.state, test.replies...)
		s := New(&core.Service{Services: services})
		c := wire.Card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		if s.WriteIdea(t.Context(), a, &c, Writing{Template: c.Prompt, Kind: "image", Model: "m", Excluded: []string{"clown"}}) == nil || len(*sent) != test.asked {
			t.Errorf("%s: the writer should report no idea after %d chats, asked %d", test.name, test.asked, len(*sent))
		}
	}
	s := New(&core.Service{})
	c := wire.Card{Prompt: "A new idea exploring a new concept."}
	if s.WriteIdea(t.Context(), accounts.Account{}, &c, Writing{Template: c.Prompt}) == nil {
		t.Error("without an assistant the writer should report no idea")
	}
}

func TestChangedAppliesTheChangeToTheSourcePrompt(t *testing.T) {
	t.Parallel()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A lantern in fog at dawn."}`)
	s := New(&core.Service{Services: services})
	w := Writing{Kind: "image", Model: "editor", Mode: "remake", Change: "Move it to another time of day.", Source: "A lantern in fog."}
	if got, err := s.Changed(t.Context(), a, w); err != nil || got != "A lantern in fog at dawn." {
		t.Fatalf("the prompt should come back changed: %q %v", got, err)
	}
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "Change: Move it to another time of day.") || !strings.Contains((*sent)[0], "drew badly") {
		t.Fatalf("the writer should be given the change and the mode: %v", *sent)
	}
	unchangedServices, a, _ := dreamtest.FakeChat(t, "resident", `{"prompt":"a lantern in fog"}`)
	unchanged := New(&core.Service{Services: unchangedServices})
	if _, err := unchanged.Changed(t.Context(), a, w); !errors.Is(err, asking.ErrUnusable) {
		t.Fatalf("a reply that changes nothing should fail the change: %v", err)
	}
}

func TestWriteClipWritesTheMotionPromptForTheModel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, sent := dreamtest.FakeChat(t, "resident", dreamtest.H3Reply)
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	var image int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,caption)
			VALUES (?,'image','x',832,1248,0,'image/png','photo of a woman running on a boardwalk','m',0,'A woman in black leggings runs on a wet boardwalk at dawn.') RETURNING id`, a.ID).Scan(&image)
	}); err != nil {
		t.Fatal(err)
	}
	cards := map[string]capability.Set{"h3": {Kind: "video", Audio: true, Length: &capability.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	c := wire.Card{Kind: "video", Source: "animate", Prompt: "photo of a woman running on a boardwalk", Inputs: json.RawMessage(`{"model":"h3"}`),
		Clip: wire.ClipWriting{Opening: image, Theme: "Cut once to reveal."}}
	s.WriteClip(ctx, a, &c, cards, 8, "sometimes")
	if !strings.HasPrefix(c.Prompt, h3.FirstFrame+"\n\nintegrated_multimodal_description: [Shot 1]") || !strings.HasSuffix(c.Prompt, "non_diegetic_music: N/A") {
		t.Fatalf("an H3 clip should take the written sections after one first-frame line, with nothing after its music:\n%s", c.Prompt)
	}
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "A woman in black leggings runs") || !strings.Contains((*sent)[0], "Theme: Cut once to reveal.") ||
		!strings.Contains((*sent)[0], "lip-synced") || !strings.Contains((*sent)[0], "The clip lasts 8 seconds") {
		t.Fatalf("the writer should be given the picture, the theme, the model's sound and the clip's length: %v", *sent)
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Params["seconds"] != "8" {
		t.Fatalf("the card should keep the length the writer paced: %+v", in.Params)
	}

	// Pick for Me as the theme chooses for the picture in a call of its own, then runs what it chose.
	picking := templates.Choice{Asks: "Choose one.", Among: []templates.Template{{Name: "Chase", Description: "After it.", Kind: "animate", Instruction: "Run after it."},
		{Name: "Pause", Description: "A breath.", Kind: "animate", Instruction: "Catch a breath."}}}
	services, a2, chosen := dreamtest.FakeChat(t, "resident", `{"choice":"Pause"}`, dreamtest.H3Reply)
	p := New(&core.Service{Services: services})
	var pier int64
	if err := p.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,caption)
			VALUES (?,'image','x',832,1248,0,'image/png','a pier','m',0,'A quiet pier.') RETURNING id`, a2.ID).Scan(&pier)
	}); err != nil {
		t.Fatal(err)
	}
	c = wire.Card{Kind: "video", Source: "animate", Prompt: "a pier", Inputs: json.RawMessage(`{"model":"h3"}`), Clip: wire.ClipWriting{Opening: pier, Choice: picking}}
	if err := p.WriteClip(ctx, a2, &c, cards, 8, "sometimes"); err != nil || len(*chosen) != 2 || !strings.Contains((*chosen)[0], "A quiet pier.") ||
		!strings.Contains((*chosen)[1], "Theme: Catch a breath.") || strings.Contains((*chosen)[1], "Chase") {
		t.Fatalf("Pick for Me should run what it chose for the picture: %v %v", err, *chosen)
	}
	if in := wire.ReadInputs(c.Inputs); !strings.Contains(in.Ideas[0].Detail, "Pick for Me chose Pause") {
		t.Errorf("Prompt History doesn't name what Pick for Me chose: %+v", in.Ideas)
	}

	// A ticked modifier is chosen for the picture too, or none, and Prompt History says which. One that can't be
	// chosen costs the clip nothing else.
	music := templates.Template{Name: "Music", Description: "Adds a score.", Kind: "animate", Modifier: true, Instruction: "Add music that suits the scene."}
	for reply, want := range map[string]struct {
		note  string
		folds bool
		asks  int
	}{
		`{"choice":"Music"}`: {"Dream chose the Music modifier", true, 2},
		`{"choice":"None"}`:  {"Dream chose no modifier", false, 2},
		`{"choice":"Rain"}`:  {"Written without a modifier, as none could be chosen", false, 3},
	} {
		replies := []string{reply, dreamtest.H3Reply}
		if want.asks == 3 {
			replies = []string{reply, reply, dreamtest.H3Reply}
		}
		services, account, asked := dreamtest.FakeChat(t, "resident", replies...)
		m := New(&core.Service{Services: services})
		g := dreamtest.Shelf{T: t, DB: m.Store, A: account}
		c = wire.Card{Kind: "video", Source: "animate", Prompt: "a pier", Inputs: json.RawMessage(`{"model":"h3"}`),
			Clip: wire.ClipWriting{Opening: g.Image("a pier", nil), Modifiers: templates.Modifying([]templates.Template{music}, dreamtest.Seeded()), Taste: []string{taste.NeverLead + "gulls"}}}
		if err := m.WriteClip(ctx, account, &c, cards, 8, "sometimes"); err != nil || len(*asked) != want.asks || !strings.Contains((*asked)[0], "gulls") ||
			strings.Contains((*asked)[want.asks-1], music.Instruction) != want.folds {
			t.Fatalf("%s: %v %v", reply, err, *asked)
		}
		if in := wire.ReadInputs(c.Inputs); !strings.Contains(in.Ideas[0].Detail, want.note) {
			t.Errorf("%s: Prompt History should say %q: %+v", reply, want.note, in.Ideas)
		}
	}

	// Once no model could look at the picture, the rest of the clip is written without waiting for one again.
	models, err := p.Radiance.Catalogue(ctx, p.Store.Models, a2)
	if err != nil {
		t.Fatal(err)
	}
	*chosen = nil
	clip := motion.Clip{Pictures: []string{"data:image/png;base64,AA=="}, Ask: p.Ask(a2, models), See: p.see(a2, models), Wait: WriterWait}
	if theme, err := pick(ctx, picking, motion.Brief{Opening: &items.Media{Kind: "image", Caption: "A quiet pier."}}, &clip); err != nil ||
		theme.Name != "Pause" || clip.Pictures != nil || len(*chosen) != 1 || strings.Contains((*chosen)[0], "base64") {
		t.Fatalf("chose %q with %d pictures left, %v: %v", theme.Name, len(clip.Pictures), err, *chosen)
	}

	// Without a theme an animate card whose writer fails returns false rather than falling back to
	// a static still-image prompt.
	c = wire.Card{Kind: "video", Source: "animate", Prompt: "photo of a woman running on a boardwalk", Inputs: json.RawMessage(`{"model":"h3"}`), Clip: wire.ClipWriting{Opening: image, Excluded: []string{"gulls"}}}
	if s.WriteClip(ctx, a, &c, cards, 5, "off") == nil {
		t.Fatalf("a failed animate writeClip should return false rather than queuing a static prompt: %q", c.Prompt)
	}
	if strings.Contains(c.Prompt, "Continuing directly from <Picture 1>") {
		t.Fatalf("a failed animate card must not wrap its still-image prompt:\n%s", c.Prompt)
	}

	// On an extend card (whose source prompt is already motion), a second rejected cut reports
	// false so propose drops it.
	c = wire.Card{Kind: "video", Source: "extend", Prompt: h3.FirstFrame + "\n\n" + dreamtest.H3Prompt, Inputs: json.RawMessage(`{"model":"h3"}`), Clip: wire.ClipWriting{Opening: image}}
	if s.WriteClip(ctx, a, &c, cards, 8, "sometimes") == nil {
		t.Fatal("a rejected extend writeClip should return false")
	}

	// Remastering a non-H3 clip onto H3 adapts its plain-prose prompt into H3's sections.
	servicesRem, aRem, sentRem := dreamtest.FakeChat(t, "resident", dreamtest.Written(`integrated_multimodal_description: [Shot 1] Live-action, a medium shot of the woman shown in <Picture 1> walking down the pier.

overall_soundscape: Footsteps on timber and distant gulls.

non_diegetic_music: N/A`))
	sRem := New(&core.Service{Services: servicesRem})
	if err := library.Migrate(ctx, sRem.Store); err != nil {
		t.Fatal(err)
	}
	rem := wire.Card{Kind: "video", Source: "remaster", Prompt: "She walks down the timber pier as gulls call overhead.",
		Inputs: json.RawMessage(`{"model":"h3","referenceIds":[1]}`)}
	sRem.WriteRemasterPrompt(ctx, aRem, &rem, "ltx-2.5", nil)
	if len(*sentRem) != 1 || !strings.HasPrefix(rem.Prompt, h3.FirstFrame+"\n\nintegrated_multimodal_description: [Shot 1]") {
		t.Fatalf("remastering LTX onto H3 should adapt the prompt to H3 format: chats=%d prompt=%q", len(*sentRem), rem.Prompt)
	}

	// Taste Always phrases must not corrupt H3's trailing non_diegetic_music section.
	always := taste.Steering{Always: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "35mm film grain", Always: true}}}}
	completed := always.Complete(h3.FirstFrame + "\n\n" + dreamtest.H3Prompt)
	if !strings.HasSuffix(completed, "non_diegetic_music: N/A") || !strings.Contains(strings.Split(completed, "overall_soundscape:")[0], "35mm film grain") {
		t.Fatalf("Complete corrupted H3 sections:\n%s", completed)
	}

	services, a, sent = dreamtest.FakeChat(t, "resident", dreamtest.H3Reply)
	s = New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c = wire.Card{Kind: "video", Source: "explore", Prompt: "A woman runs along a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	s.WriteClip(ctx, a, &c, cards, 8, "sometimes")
	if !strings.HasPrefix(c.Prompt, "integrated_multimodal_description: [Shot 1]") || len(*sent) != 1 ||
		!strings.Contains((*sent)[0], `openingScene`) || !strings.Contains((*sent)[0], "receives only your prompt") ||
		!strings.Contains(string(c.Inputs), `"ideas"`) {
		t.Fatalf("a new idea's clip opens on its scene, without a first-frame line:\n%s\n%v", c.Prompt, *sent)
	}

	// A reply that leads with the writer's planning is never the prompt: it is asked again, and only
	// the sections the format requires are kept.
	planning := "I need craft prompt only three sections ~250 words. Should analyze image and plan.\n\n"
	services, a, sent = dreamtest.FakeChat(t, "resident", planning+dreamtest.H3Prompt, dreamtest.Written(planning+dreamtest.H3Prompt))
	s = New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c = wire.Card{Kind: "video", Source: "explore", Prompt: "A woman runs along a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	s.WriteClip(ctx, a, &c, cards, 8, "sometimes")
	if c.Prompt != dreamtest.H3Prompt || len(*sent) != 2 || !strings.Contains((*sent)[1], "no JSON object") {
		t.Fatalf("a clip should take only the written sections, asking again after a reply without them:\n%s\n%d chats", c.Prompt, len(*sent))
	}

	c = wire.Card{Kind: "video", Source: "explore", Prompt: "A woman runs along a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	(New(&core.Service{})).WriteClip(ctx, a, &c, cards, 8, "sometimes")
	if c.Prompt != "A woman runs along a wet boardwalk at dawn." {
		t.Fatalf("without a chat model the clip keeps its prompt: %q", c.Prompt)
	}
}

// The writer loads up to two offered LoRAs only where it chooses them, never two doing one job.
func TestWriterChoosesAnOfferedLoRAOnlyWhereItFits(t *testing.T) {
	t.Parallel()
	offered := []wire.LoRA{{Name: "ink", Weight: .8}, {Name: "glow", Weight: 1}, {Name: "grain", Weight: .5}}
	known := loras.LoRAs{"ink": {Description: "line drawing", Role: loras.RoleStyle}, "grain": {Role: loras.RoleStyle}, "glow": {Role: loras.RoleEnhancer}}
	for reply, want := range map[string]string{
		`{"prompt":"An ink drawing of a heron.","loras":["ink"]}`:                `[{"name":"ink","weight":0.8}]`,
		`{"prompt":"An ink drawing of a heron.","loras":["ink","glow"]}`:         `[{"name":"ink","weight":0.8},{"name":"glow","weight":1}]`,
		`{"prompt":"An ink drawing of a heron.","loras":["ink","grain"]}`:        `[{"name":"ink","weight":0.8}]`,
		`{"prompt":"An ink drawing of a heron.","loras":["ink","glow","grain"]}`: `[{"name":"ink","weight":0.8},{"name":"glow","weight":1}]`,
		`{"prompt":"A lighthouse in a storm.","loras":[]}`:                       "null",
		`{"prompt":"A lighthouse in a storm.","loras":["unknown"]}`:              "null",
	} {
		services, a, sent := dreamtest.FakeChat(t, "resident", reply)
		s := New(&core.Service{Services: services})
		w := Writing{Template: "A new idea.", Kind: "image", Model: "m", Offered: offered, Known: known}
		c := wire.Card{Prompt: w.Template, Inputs: json.RawMessage(`{}`)}
		if err := s.WriteIdea(t.Context(), a, &c, w); err != nil {
			t.Fatal("the writer should report the written idea")
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if got, _ := json.Marshal(in.Params["loras"]); string(got) != want {
			t.Errorf("%s: loras %s, want %s", reply, got, want)
		}
		if !strings.Contains((*sent)[0], "ink (Ink: line drawing;") || !strings.Contains((*sent)[0], "or two that serve different roles, or none") {
			t.Errorf("the writer should be offered the LoRAs with what they do: %s", (*sent)[0])
		}
	}
}

// A written idea is one picture of one moment: a layout or a list goes back to the writer, unless a
// project's brief asks for that layout; ordinary scenes that share the words stay.
func TestWriterRejectsCollagesAndLists(t *testing.T) {
	t.Parallel()
	w := Writing{}
	for prompt, rejected := range map[string]bool{
		"A collage of beach snapshots pinned to a corkboard.":                     true,
		"A split-screen of a dancer at dawn and at dusk.":                         true,
		"Four panels showing a cat stalking, pouncing, missing and sulking.":      true,
		"A photo grid of street portraits.":                                       true,
		"A before-and-after comparison of a renovated kitchen.":                   true,
		"- A fox in snow\n- A fox in rain":                                        true,
		"A roofer bolts solar panels onto a barn as storm clouds gather.":         false,
		"Two friends walk side by side along a frosted pier before dawn.":         false,
		"A painter studies three frames of her work leaning against a cold wall.": false,
	} {
		if got := w.Fresh(accounts.Account{}, "").Problem(prompt) != ""; got != rejected {
			t.Errorf("%q: rejected %v, want %v (%s)", prompt, got, rejected, w.Fresh(accounts.Account{}, "").Problem(prompt))
		}
	}
	comic := Writing{Project: &wire.Project{Brief: wire.Brief{Description: "A four-panel comic strip about a lighthouse cat."}}}
	if problem := comic.Fresh(accounts.Account{}, "").Problem("Four panels: a cat climbs, slips, dangles and naps."); problem != "" {
		t.Errorf("a brief that asks for panels should get them: %s", problem)
	}
}

// A taste idea makes up whoever it shows, unlike those saved.
func TestTasteIdeasMakeUpNewPeople(t *testing.T) {
	t.Parallel()
	w := Writing{Template: "A new idea from a liked prompt.", Kind: "image", Model: "m", Basis: "A potter", Saved: []string{"a tall man with a beard"}}
	messages := w.Fresh(accounts.Account{}, "").Messages("")
	asked := messages[0].Content + messages[1].Content
	for _, want := range []string{"Anyone shown is someone new", "a tall man with a beard"} {
		if !strings.Contains(asked, want) {
			t.Errorf("the writer should be told %q: %s", want, asked)
		}
	}
}

func TestWritersPassFullLoRAMetadataAndGuidesAndDropUnchosenLoRAs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	seedLoRAs := func(t *testing.T, db *store.Store) {
		t.Helper()
		if err := library.Migrate(ctx, db); err != nil {
			t.Fatal(err)
		}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
				VALUES (0,'loras','ink_wash','Ink Wash','Sumi-e brush texture','{"role":"style","triggers":["sumi ink","brushwork"],"guidance":"Describe ink bleeds on cold-press paper."}',0,1),
				       (0,'guides','ink_wash','Ink Wash Guide','','{"instruction":"Keep backgrounds spare with high contrast."}',0,1),
				       (0,'guides','minimax_h3','H3 Guide','','{"instruction":"Lead with a single concrete physical action."}',0,1)`); err != nil {
				return err
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Video WriteIdea receives both the video model's prompting guide and full LoRA metadata + guides,
	// and never force-attaches an offered LoRA when the writer returns [].
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A ferryman poles a skiff through reeds at first light.","loras":[]}`)
	s := New(&core.Service{Services: services})
	seedLoRAs(t, s.Store)
	c := wire.Card{Prompt: "A new idea.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	w := Writing{
		Template: c.Prompt,
		Kind:     "video",
		Model:    "h3",
		Offered:  []wire.LoRA{{Name: "ink_wash", Weight: 0.8}},
	}
	if err := s.WriteIdea(ctx, a, &c, w); err != nil {
		t.Fatal("writeIdea should succeed")
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if len(learn.StackOf(in.Params["loras"])) != 0 {
		t.Fatalf("writeIdea must not force-attach unchosen LoRAs: %v", in.Params["loras"])
	}
	for _, want := range []string{
		"Lead with a single concrete physical action.",
		"Ink Wash: Sumi-e brush texture",
		"role: style",
		"triggers: sumi ink, brushwork",
		"Describe ink bleeds on cold-press paper.",
		"Keep backgrounds spare with high contrast.",
	} {
		if !strings.Contains((*sent)[0], want) {
			t.Errorf("video writeIdea prompt missing %q:\n%s", want, (*sent)[0])
		}
	}

	// Changed passes loaded LoRA details and prompting guides to the change writer.
	services, a, sent = dreamtest.FakeChat(t, "resident", `{"prompt":"A ferryman poles a skiff through misty reeds in sumi ink."}`)
	s = New(&core.Service{Services: services})
	seedLoRAs(t, s.Store)
	s.Changed(ctx, a, Writing{
		Kind:   "image",
		Model:  "m",
		Change: "Add morning mist.",
		Source: "A ferryman poles a skiff through reeds.",
		LoRAs:  []string{"ink_wash"},
	})
	for _, want := range []string{"sumi ink, brushwork", "Describe ink bleeds on cold-press paper.", "Keep backgrounds spare with high contrast."} {
		if !strings.Contains((*sent)[0], want) {
			t.Errorf("a change's prompt missing %q:\n%s", want, (*sent)[0])
		}
	}

	// A clip written again names the LoRAs it runs with once, however many it had before.
	one, _ := json.Marshal(map[string]any{"prompt": dreamtest.H3Prompt, "loras": []string{"ink_wash"}})
	two, _ := json.Marshal(map[string]any{"prompt": dreamtest.H3Prompt, "loras": []string{"ink_wash", "slow_pan"}})
	services, a, _ = dreamtest.FakeChat(t, "resident", string(one), string(two))
	s = New(&core.Service{Services: services})
	seedLoRAs(t, s.Store)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'loras','slow_pan','Slow Pan','A pan','{"role":"motion"}',0,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	c = wire.Card{Kind: "video", Source: "animate", Reason: "Animating an image you liked", Prompt: "a ferryman in reeds", Inputs: json.RawMessage(`{"model":"h3"}`),
		Clip: wire.ClipWriting{Theme: "Cut once.", Offered: []wire.LoRA{{Name: "ink_wash", Weight: 0.7}, {Name: "slow_pan", Weight: 0.7}}}}
	for _, want := range []string{" with the Ink Wash LoRA", " with the Ink Wash and Slow Pan LoRAs"} {
		if err := s.WriteClip(ctx, a, &c, map[string]capability.Set{"h3": {Kind: "video"}}, 8, "off"); err != nil || c.Reason != "Animating an image you liked"+want {
			t.Errorf("the reason is %q, want it to end %q: %v", c.Reason, want, err)
		}
	}

	// WriteClip passes offered LoRA metadata + guides, attaches chosen LoRAs and drops unchosen ones.
	replyWithLoRA, _ := json.Marshal(map[string]any{"prompt": dreamtest.H3Prompt, "loras": []string{"ink_wash"}})
	replyNoLoRA, _ := json.Marshal(map[string]any{"prompt": dreamtest.H3Prompt, "loras": []string{}})
	cards := map[string]capability.Set{"h3": {Kind: "video", Audio: true, Length: &capability.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	for _, tc := range []struct {
		name  string
		reply string
		want  []string
	}{
		{"chosen", string(replyWithLoRA), []string{"ink_wash"}},
		{"dropped", string(replyNoLoRA), nil},
	} {
		services, a, sent := dreamtest.FakeChat(t, "resident", tc.reply)
		s := New(&core.Service{Services: services})
		seedLoRAs(t, s.Store)
		c := wire.Card{
			Kind:   "video",
			Source: "animate",
			Reason: "Animating an image you liked",
			Prompt: "a ferryman in reeds",
			Inputs: json.RawMessage(`{"model":"h3"}`),
			Clip:   wire.ClipWriting{Theme: "Cut once.", Offered: []wire.LoRA{{Name: "ink_wash", Weight: 0.7}}},
		}
		if s.WriteClip(ctx, a, &c, cards, 8, "off") != nil {
			t.Fatalf("%s: writeClip should succeed", tc.name)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if got := learn.Names(learn.StackOf(in.Params["loras"])); !slices.Equal(got, tc.want) {
			t.Errorf("%s: loras = %v, want %v", tc.name, got, tc.want)
		}
		if len(tc.want) > 0 && !strings.Contains(c.Reason, "Ink Wash LoRA") {
			t.Errorf("%s: expected reason to name chosen LoRA, got %q", tc.name, c.Reason)
		}
		if len(tc.want) == 0 && strings.Contains(c.Reason, "LoRA") {
			t.Errorf("%s: reason should not mention unchosen LoRA, got %q", tc.name, c.Reason)
		}
		for _, want := range []string{"sumi ink, brushwork", "Describe ink bleeds on cold-press paper.", "Keep backgrounds spare with high contrast."} {
			if !strings.Contains((*sent)[0], want) {
				t.Errorf("%s: writeClip prompt missing %q:\n%s", tc.name, want, (*sent)[0])
			}
		}
	}
}

func TestExtendRejectsVerbatimRepeatAndReturnsFalseOnFailure(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	// Verbatim repeat of the prior clip's prompt must be rejected on extend, returning false when retries fail.
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A woman walks across a wet boardwalk at dawn."}`, `{"prompt":"A woman walks across a wet boardwalk at dawn."}`)
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	cards := map[string]capability.Set{"clip": {Kind: "video", Length: &capability.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	c := wire.Card{Kind: "video", Source: "extend", Prompt: "A woman walks across a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"clip"}`)}
	if s.WriteClip(ctx, a, &c, cards, 8, "off") == nil {
		t.Fatal("extend writeClip must return false when the writer only repeats the source prompt")
	}
	if len(*sent) != 2 || !strings.Contains((*sent)[1], "repeats the previous clip") {
		t.Fatalf("expected retry rejecting verbatim source prompt repeat: %v", *sent)
	}
}

// A clip never takes a reply with something the person dislikes, however else it reads, while slow
// wording is used as it is at once, even in a clip asked to be fast.
func TestAClipWithADislikeFailsWhileASlowOneIsUsed(t *testing.T) {
	t.Parallel()
	cards := map[string]capability.Set{"clip": {Kind: "video", Length: &capability.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	for reply, want := range map[string]string{
		"A gull slowly lands beside a red umbrella.": "",
		"A gull slowly lands beside a red bench.":    "A gull slowly lands beside a red bench.",
	} {
		services, a, sent := dreamtest.FakeChat(t, "resident", dreamtest.Written(reply), dreamtest.Written(reply))
		s := New(&core.Service{Services: services})
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		c := wire.Card{Kind: "video", Source: "extend", Prompt: "A woman walks across a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"clip"}`),
			Clip: wire.ClipWriting{Theme: "A fast landing.", Avoided: []string{"umbrella"}}}
		err := s.WriteClip(t.Context(), a, &c, cards, 8, "off")
		asks := 1
		if want == "" {
			asks = 2
		}
		if len(*sent) != asks || errors.Is(err, asking.ErrUnusable) != (want == "") || want != "" && (err != nil || c.Prompt != want) {
			t.Errorf("%q: got %q, %v after %d asks, want %q", reply, c.Prompt, err, len(*sent), want)
		}
	}
}

// Background Text gives way to its uncensored version, only for an account that prefers it and may.
func TestWriteIdeaPrefersTheUncensoredVersion(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		access, on bool
		want       string
	}{{true, true, "cloud/text-uncensored"}, {true, false, "cloud/text"}, {false, true, "cloud/text"}} {
		services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		s := New(&core.Service{Services: services})
		var used []string
		answer := func(messages []radiance.ChatMessage) string {
			if reply, ok := ideastest.Reply(messages[0].Content); ok {
				return reply
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`
		}
		s.Assistant = &choosing.Assistant{Model: "cloud/text",
			CloudModels: func(context.Context) ([]radiance.Model, error) {
				return []radiance.Model{{ID: "cloud/text"}, {ID: "cloud/text-uncensored"}}, nil
			},
			CloudChat: func(_ context.Context, model string, messages []radiance.ChatMessage) (string, error) {
				used = append(used, model)
				return answer(messages), nil
			}}
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		a.Access.Features = map[string]bool{"cloudModels": true, "uncensoredModels": c.access}
		if c.on {
			if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
				if _, err := tx.Exec(`INSERT INTO account_preferences(account_id,value) VALUES (?,'{"preferUncensored":true}')`, a.ID); err != nil {
					return err
				}
				_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
					VALUES (0,'models','cloud/text','Text','','{"kind":"chat","uncensoredVersion":"cloud/text-uncensored"}',0,1)`)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
		idea := wire.Card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
		if s.WriteIdea(t.Context(), a, &idea, Writing{Template: idea.Prompt, Kind: "image", Model: "m"}) != nil || len(*sent) != 0 || !slices.Equal(used, []string{c.want, c.want}) {
			t.Errorf("access %v, on %v: asked %v and %d local, want %s", c.access, c.on, used, len(*sent), c.want)
		}
	}
}

// Dream's writer reads a model's guide for the kind of run it writes.
func TestTheWriterReadsTheGuideForItsRun(t *testing.T) {
	t.Parallel()
	for want, w := range map[string]Writing{"image": {Kind: "image", Mode: "remake"}, "video": {Kind: "video"}} {
		if got := w.run().Kind; got != want {
			t.Errorf("a %s %s reads the guide for %q, want %q", w.Kind, w.Mode, got, want)
		}
	}
}

// A model that reads images names a clip's idea looking at the picture it opens on. Where it fails the
// text model names it from what is written, is told of no picture, and writes the motion too.
func TestAClipsIdeaComesFromItsPicture(t *testing.T) {
	t.Parallel()
	for _, blind := range []bool{false, true} {
		services, a, _ := dreamtest.FakeChat(t, "cold")
		var sighted []radiance.ChatMessage
		sees := radiance.Model{ID: "cloud/text"}
		sees.Capabilities.ImageInput = true
		var last []radiance.ChatMessage
		services.Assistant = &choosing.Assistant{Model: "cloud/text",
			CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{sees}, nil },
			CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
				if last = messages; len(messages[1].Images) > 0 {
					if sighted = messages; blind {
						return "", errors.New("upstream said 400: invalid image_url")
					}
				}
				reply, _ := ideastest.Reply(messages[0].Content)
				return reply, nil
			}}
		a.Access.Features = map[string]bool{"cloudModels": true}
		s := New(&core.Service{Services: services})
		clip := motion.Clip{Brief: motion.Brief{Opening: &items.Media{Kind: "image", Caption: "A keeper"}}, Pictures: []string{"data:image/webp;base64,AA=="},
			Ask: s.Ask(a, nil), See: s.see(a, nil), Wait: WriterWait}
		steps, err := clip.Idea(t.Context(), func(ask ideas.Ask) ideas.Compiler { return s.Compiler(ask, true) }, ideas.Brief{})
		if err != nil || len(steps) != 1 || (len(clip.Pictures) == 0) != blind {
			t.Fatalf("blind %v: got %+v, pictures %q, %v", blind, steps, clip.Pictures, err)
		}
		if len(sighted) == 0 || !strings.Contains(sighted[0].Content, "is attached") {
			t.Errorf("blind %v: the picture wasn't shown, or not said to be: %+v", blind, sighted)
		}
		if blind && (len(last[1].Images) > 0 || strings.Contains(last[0].Content, "is attached") || !strings.Contains(last[1].Content, "A keeper")) {
			t.Errorf("the text model should work from the words alone: %+v", last)
		}
	}
}

// The whole of a clip's writing looks at its picture: a model that reads images names the idea and writes
// the motion, and the idea says so where none could look.
func TestWriteClipLooksAtItsPicture(t *testing.T) {
	t.Parallel()
	for _, sighted := range []bool{true, false} {
		services, a, _ := dreamtest.FakeChat(t, "cold")
		files, err := media.New(filepath.Join(t.TempDir(), "studio"), services.Store, events.New())
		if err != nil {
			t.Fatal(err)
		}
		var data bytes.Buffer
		if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 64, 64))); err != nil {
			t.Fatal(err)
		}
		picture, err := files.Receive(t.Context(), io.NopCloser(&data), a.ID, "pier.png", provenance.Origin{Kind: "upload"})
		if err != nil {
			t.Fatal(err)
		}
		reads := radiance.Model{ID: "cloud/text"}
		reads.Capabilities.ImageInput = sighted
		var looked []bool
		services.Media = files
		services.Assistant = &choosing.Assistant{Model: "cloud/text",
			CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{reads}, nil },
			CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
				looked = append(looked, len(messages[1].Images) > 0)
				if reply, ok := ideastest.Reply(messages[0].Content); ok {
					return reply, nil
				}
				return dreamtest.H3Reply, nil
			}}
		a.Access.Features = map[string]bool{"cloudModels": true}
		s := New(&core.Service{Services: services})
		c := wire.WithInputs(wire.Card{Kind: "video", Source: "animate", Prompt: "a pier", Clip: wire.ClipWriting{Opening: picture.ID}}, wire.Inputs{Model: "h3"})
		if err := s.WriteClip(t.Context(), a, &c, map[string]capability.Set{"h3": {Kind: "video"}}, 8, "off"); err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if !slices.Equal(looked, []bool{sighted, sighted}) || len(in.Ideas) != 1 || strings.Contains(in.Ideas[0].Detail, "not from looking at it") == sighted {
			t.Errorf("sighted %v: looked at the picture %v, idea %+v", sighted, looked, in.Ideas)
		}
	}
}

// A model that refuses a clip's pictures has refused the clip, and a caller who has gone wants none: the
// idea isn't then asked of a writer that can't see.
func TestARefusedPictureIsNotWrittenBlind(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		reply string
		err   error
		gone  bool
	}{
		"refused": {"", radiance.ErrRefused, false},
		"gone":    {"", errors.New("out"), true},
	} {
		services, a, _ := dreamtest.FakeChat(t, "cold")
		ctx, cancel := context.WithCancel(t.Context())
		blind := 0
		reads := radiance.Model{ID: "cloud/text"}
		reads.Capabilities.ImageInput = true
		services.Assistant = &choosing.Assistant{Model: "cloud/text",
			CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{reads}, nil },
			CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
				if len(messages[1].Images) == 0 {
					blind++
				}
				if c.gone {
					cancel()
				}
				return c.reply, c.err
			}}
		a.Access.Features = map[string]bool{"cloudModels": true}
		s := New(&core.Service{Services: services})
		clip := motion.Clip{Brief: motion.Brief{Opening: &items.Media{Kind: "image"}}, Pictures: []string{"data:image/webp;base64,AA=="}, Ask: s.Ask(a, nil), See: s.see(a, nil), Wait: WriterWait}
		steps, err := clip.Idea(ctx, func(ask ideas.Ask) ideas.Compiler { return s.Compiler(ask, true) }, ideas.Brief{})
		cancel()
		if err == nil || steps != nil || blind != 0 {
			t.Errorf("%s: got %+v, %v with %d asked blind", name, steps, err, blind)
		}
	}
}

// Ideas for a clip are told whether its model makes sound, a cloud one's by its own card, and the motion
// writer then hears the same. Ideas for a picture hear nothing of it.
func TestDreamsIdeasKnowWhetherAClipHasSound(t *testing.T) {
	t.Parallel()
	services, _, _ := dreamtest.FakeChat(t, "resident")
	services.Cloud = &plugin.Cloud{Generation: func(id string) (capability.Set, bool) {
		return capability.Set{Kind: "video", Audio: id == "cloud/loud"}, true
	}}
	s := New(&core.Service{Services: services})
	loud := radiance.Model{ID: "loud"}
	loud.Capabilities.Video, loud.Capabilities.VideoAudioShift = true, new(float64)
	quiet := radiance.Model{ID: "quiet"}
	quiet.Capabilities.Video = true
	for _, c := range []struct{ kind, model, want string }{
		{"video", "loud", motion.Speaking}, {"video", "quiet", "so nobody speaks"}, {"video", "cloud/loud", motion.Speaking}, {"video", "cloud/quiet", "so nobody speaks"}, {"image", "loud", ""},
	} {
		b := ideas.Brief{Kind: c.kind, Model: c.model, Goal: "Goal."}
		if err := s.sounds(t.Context(), []radiance.Model{loud, quiet}, &b); err != nil || !strings.Contains(b.Goal, c.want) || c.want == "" && b.Goal != "Goal." {
			t.Errorf("%s on %s: %q, %v", c.kind, c.model, b.Goal, err)
		}
	}
}
