package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestWriterPromptIsBoundedAndTakesTurns(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("a quiet harbour at dawn ", 60)
	w := writing{kind: "image", model: "image-model", loras: []string{"ink"}, liked: []taste.Liked{{Prompt: long, Caption: "A harbour in mist"}},
		aim: "a new concept", far: true, look: look{Medium: "a 3D render", Mood: "dreamlike"},
		steering: []string{"What they like: boats"}, motifs: []string{"fog"}, disliked: []string{"Clowns"}, titles: []string{"Ferry at Noon"},
		project: &project{Name: "Harbours", Brief: brief{Description: "Working harbours", Avoid: "cars"}}}
	for range recentIdeas {
		w.recent = append(w.recent, long)
	}
	messages := w.messages(store.Account{}, strings.Repeat("g", 10))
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
	for _, want := range []string{"What they like: boats", "This idea explores a new concept.", "Project brief (Harbours):", "- Avoid: cars", "Liked prompts:",
		"the brief comes first", "go well outside", "Loaded LoRAs — follow each prompting guide and integrate its concepts naturally:\n- ink", "Frame and dress the shot so what each loaded LoRA changes stays clearly visible."} {
		if !strings.Contains(user, want) {
			t.Errorf("the writer should be given %q:\n%s", want, user)
		}
	}
	// Its concepts are named before any cue is offered, which then only fills what the chosen one leaves open.
	const cues = "pass over any that doesn't suit it, the brief or what the medium allows: medium: a 3D render; mood, shown rather than named: dreamlike."
	if strings.Contains(user+naming, "3D render") || strings.Contains(user+naming, "dreamlike") || !strings.Contains(w.writes("a ferry docks"), cues) {
		t.Errorf("the cues should come only with the chosen idea:\n%s\n%s", user, w.writes("a ferry docks"))
	}
	for _, recent := range []string{"fog", "Clowns", "Ferry at Noon"} {
		if strings.Contains(user, recent) {
			t.Errorf("the writer shouldn't be shown %q, as it copies recent work:\n%s", recent, user)
		}
	}
	if w.project = nil; !strings.Contains(w.messages(store.Account{}, "")[1].Content, "Explore fresh ground") {
		t.Error("an idea outside a project should choose a new subject")
	}
	w.basis = long
	built := w.messages(store.Account{}, "")
	if !strings.Contains(built[1].Content, "Build on the liked prompt marked as the basis") || strings.Contains(built[1].Content, "Explore fresh ground") ||
		!strings.Contains(built[1].Content, "- Basis: a quiet harbour") || !strings.Contains(built[1].Content, "Rendered: A harbour in mist") {
		t.Errorf("a taste idea should build on its liked prompt, shown with its caption:\n%s\n%s", built[0].Content, built[1].Content)
	}
	// Ideas for one model share their whole instruction, and other models all but its end, so the
	// providers' prefix caches hold it.
	other := w
	other.basis, other.look = "", look{Medium: "ink"}
	if built[0].Content != other.messages(store.Account{}, "")[0].Content {
		t.Error("ideas for one model should share the instruction")
	}
	other.model = "other-model"
	if shared, _, _ := strings.Cut(built[0].Content, "image-model"); !strings.HasPrefix(other.messages(store.Account{}, "")[0].Content, shared) || len(shared) < 1000 {
		t.Error("ideas for different models should share the instruction up to the model")
	}
	w.basis, w.kind = "", "video"
	if video := w.messages(store.Account{}, "guide")[0].Content; !strings.Contains(video, "the medium and look their taste favors") || !strings.Contains(video, "never a photograph") ||
		strings.HasSuffix(video, "\nguide") {
		t.Errorf("a video idea's opening scene should follow their taste, without the model's format:\n%s", video)
	}
	if n := strings.Count(user, "- a quiet harbour"); n != 1 {
		t.Errorf("the writer should see the liked prompt and no recent idea, not %d prompts", n)
	}
	for line := range strings.SplitSeq(user, "\n") {
		if len([]rune(line)) > likeCharacters+2 {
			t.Fatalf("every line should be bounded: %d runes", len([]rune(line)))
		}
	}
}

func TestWriterRejectsExclusionsAndRepeats(t *testing.T) {
	t.Parallel()
	w := writing{excluded: []string{"Clown"}, recent: []string{"A red boat drifts through fog at dawn, gulls circling the mast."}, liked: []taste.Liked{{Prompt: "A cat on a windowsill, watching rain run down the glass at dusk"}}}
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
		if got := w.problem(prompt); want == "" && got != "" || want != "" && !strings.Contains(got, want) {
			t.Errorf("%q: problem %q, want %q", prompt, got, want)
		}
	}
}

// fakeChat serves one chat model in the given state, answering with replies in turn, and records
// what each chat was sent. A call that only names an idea's concepts gets none and isn't counted.
func fakeChat(t *testing.T, state string, replies ...string) (*service, store.Account, *[]string) {
	db, a := screenStore(t)
	var sent []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"writer","object":"model","state":"`+state+`","capabilities":{"chat":true,"reasoning":true,"grammar":true}},
				{"id":"h3","object":"model","state":"cold","metadata":{"family_name":"minimax_h3"},"capabilities":{"video_generation":true,"video_audio_shift":1}}]}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		reply := "{}"
		if !strings.Contains(string(body), "Don't write the prompt yet.") {
			sent = append(sent, string(body))
			reply = replies[min(len(sent), len(replies))-1]
		}
		chunk, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": reply}, "finish_reason": "stop"}}})
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: "+string(chunk)+"\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(upstream.Close)
	return &service{Store: db, Taste: tasted(db, radiance.New(upstream.URL, "")), Radiance: radiance.New(upstream.URL, ""), Assistant: &radiance.Assistant{}}, a, &sent
}

// The idea is written from the named concept least like recent work and what they passed on, none that
// Taste rules out, and the writer is told of neither.
func TestWriteIdeaTakesTheConceptLeastLikeRecentWork(t *testing.T) {
	t.Parallel()
	const keeper, clown, baker, potter = "a keeper climbs a lighthouse stair", "a clown naps on a tram", "a baker dusts loaves in a cellar", "a potter shapes a bowl in a barn"
	for name, test := range map[string]struct {
		w        writing
		concepts []string
		want     string
	}{
		"the strongest":     {writing{}, []string{keeper, baker}, keeper},
		"made lately":       {writing{titles: []string{"Lighthouse Stair"}}, []string{keeper, baker}, baker},
		"passed on lately":  {writing{disliked: []string{"Lighthouse Keeper"}}, []string{keeper, baker}, baker},
		"a repeated motif":  {writing{motifs: []string{"fog", "bakery"}}, []string{baker, potter}, potter},
		"never included":    {writing{excluded: []string{"clown"}, titles: []string{"Lighthouse Stair"}}, []string{clown, " ", keeper}, keeper},
		"disliked words":    {writing{avoided: []string{"clown"}}, []string{clown, baker}, baker},
		"named by a brief":  {writing{avoided: []string{"clown"}, project: &project{Brief: brief{Description: "a clown's day"}}}, []string{clown, baker}, clown},
		"none left to take": {writing{excluded: []string{"clown"}}, []string{clown}, ""},
	} {
		s, a, _ := fakeChat(t, "resident", "")
		var asked []string
		s.Assistant = &radiance.Assistant{Model: "cloud/text", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked = append(asked, messages[1].Content)
			if len(asked) == 1 {
				reply, err := json.Marshal(map[string][]string{"concepts": test.concepts})
				return string(reply), err
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}}
		c := card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
		test.w.template, test.w.kind, test.w.model = c.Prompt, "image", "m"
		if err := s.writeIdea(t.Context(), a, &c, test.w); err != nil || len(asked) != 2 {
			t.Fatalf("%s: asked %d times: %v", name, len(asked), err)
		}
		_, got, _ := strings.Cut(asked[1], "keeping its subject, action and place: ")
		if got, _, _ = strings.Cut(got, "\n"); got != test.want {
			t.Errorf("%s: wrote %q, want %q", name, got, test.want)
		}
	}
}

func TestWriteIdeaRewritesARepeat(t *testing.T) {
	t.Parallel()
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A red boat in fog."}`, `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
	w := writing{template: "A new idea exploring a new concept.", kind: "video", model: "video-model",
		liked: []taste.Liked{{Prompt: "A cat"}}, recent: []string{"A red boat in fog"}}
	c := card{Prompt: w.template, Reason: "Exploring a new concept", Inputs: json.RawMessage(`{"model":"video-model"}`)}
	if err := s.writeIdea(t.Context(), a, &c, w); err != nil {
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
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.Reason != "Exploring a new concept" || in.Model != "video-model" || len(in.Likes) != 1 {
		t.Errorf("the card should say what the written idea drew on: %q %+v", c.Reason, in)
	}
}

func TestWriteIdeaAsksTheCloudAssistantFirst(t *testing.T) {
	t.Parallel()
	for _, model := range []string{"cloud/text", ""} {
		s, a, sent := fakeChat(t, "resident", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		var asked int
		s.Assistant = &radiance.Assistant{Model: model, CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
			asked++
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}}
		c := card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		written := s.writeIdea(t.Context(), a, &c, writing{template: c.Prompt, kind: "image", model: "m"}) == nil
		if cloud := model != ""; !written || cloud != (asked == 2) || cloud == (len(*sent) == 1) {
			t.Errorf("assistant model %q: written %v, cloud asks %d, local chats %d, prompt %q", model, written, asked, len(*sent), c.Prompt)
		}
	}
}

func TestWriteIdeaUsesTheWriterModelWhereTheAccountMayUseIt(t *testing.T) {
	t.Parallel()
	for _, uncensored := range []bool{true, false} {
		s, a, sent := fakeChat(t, "resident", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		var used []string
		s.WriterModel = "cloud/writer-uncensored"
		s.Cloud = &plugin.Cloud{Converse: func(ctx context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			used = append(used, model)
			if !radiance.MayUncensor(ctx) {
				t.Errorf("the writer model's refusal should reach its uncensored version")
			}
			if radiance.MaxTokens(ctx) != 1500 {
				t.Errorf("the writer model should get the writer's token cap")
			}
			return radiance.ChatMessage{Content: `{"prompt":"A glassblower shapes a vase at a furnace."}`}, nil
		}}
		a.Access.Features = map[string]bool{"uncensoredModels": uncensored}
		c := card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		written := s.writeIdea(t.Context(), a, &c, writing{template: c.Prompt, kind: "image", model: "m"}) == nil
		if !written || uncensored != (len(used) == 2) || uncensored == (len(*sent) == 1) {
			t.Errorf("uncensored access %v: written %v, writer model asks %v, local chats %d", uncensored, written, used, len(*sent))
		}
	}
}

// Dream's writer model may be a preset, which writes with its setup and, where its model is out,
// with its fallback.
func TestWriteIdeaUsesAPresetAsItsWriter(t *testing.T) {
	t.Parallel()
	for _, out := range []bool{false, true} {
		s, a, sent := fakeChat(t, "cold", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		s.WriterModel = "preset:everyone:Helper"
		presets := []store.ChatPreset{{Name: "Helper", Model: "cloud/writer", FallbackModel: "cloud/spare", Instructions: "Favor quiet scenes."}}
		if err := s.Store.SaveSetting(t.Context(), a.ID, store.PresetsKey, presets, nil); err != nil {
			t.Fatal(err)
		}
		var used []string
		answer := func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
			used = append(used, model)
			if _, messages = radiance.Prepared(ctx, model, messages); !strings.Contains(messages[0].Content, "Favor quiet scenes.") {
				t.Errorf("%s wrote without the preset's instructions", model)
			}
			if out && model == "cloud/writer" {
				return "", errors.New("out")
			}
			return `{"prompt":"A glassblower shapes a vase at a furnace."}`, nil
		}
		s.Assistant = &radiance.Assistant{Presets: s.Store.Preset, CloudChat: answer}
		s.Cloud = &plugin.Cloud{Converse: func(ctx context.Context, model string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			reply, err := answer(ctx, model, messages)
			return radiance.ChatMessage{Content: reply}, err
		}}
		c := card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		err := s.writeIdea(t.Context(), a, &c, writing{template: c.Prompt, kind: "image", model: "m"})
		if err != nil || used[0] != "cloud/writer" || slices.Contains(used, "cloud/spare") != out || len(*sent) > 0 || !strings.Contains(c.Prompt, "glassblower") {
			t.Errorf("out %v: %v wrote %q: %v", out, used, c.Prompt, err)
		}
	}
}

// Dream's text model is the same whether or not anyone is here: the assistant's Radiance model,
// which writes only while nobody is here, and a cloud one only where it names none.
func TestDreamWritesWithOneModelHereOrAway(t *testing.T) {
	t.Parallel()
	const reply = `{"prompt":"A glassblower shapes a vase at a furnace."}`
	for _, c := range []struct{ writer, model, away, here, gone string }{
		{"cloud/writer", "cloud/text", "writer", "", "writer"},
		{"", "writer", "cloud/away", "", "writer"},
		{"cloud/writer", "cloud/text", "", "cloud/writer", "cloud/writer"},
		{"", "cloud/text", "cloud/away", "cloud/text", "cloud/text"},
		{"", "", "writer", "", "writer"},
	} {
		for _, unattended := range []bool{false, true} {
			s, a, sent := fakeChat(t, "cold", reply)
			var used string
			s.WriterModel = c.writer
			s.Cloud = &plugin.Cloud{Converse: func(_ context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				used = model
				return radiance.ChatMessage{Content: reply}, nil
			}}
			s.Assistant = &radiance.Assistant{Model: c.model, Away: c.away, Unattended: func(context.Context) bool { return unattended },
				CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
					used = model
					return reply, nil
				}}
			idea := card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
			err := s.writeIdea(t.Context(), a, &idea, writing{template: idea.Prompt, kind: "image", model: "m"})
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

// A refusal that reaches Dream is final, its uncensored version already tried, and Dream says so.
func TestRefusedIdeaIsFinal(t *testing.T) {
	t.Parallel()
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A glassblower shapes a vase at a furnace."}`)
	asked := 0
	s.WriterModel = "cloud/writer"
	s.Cloud = &plugin.Cloud{Converse: func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		asked++
		return radiance.ChatMessage{Content: "I'm sorry, but I can't help with that."}, nil
	}}
	c := card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
	err := s.writeIdea(t.Context(), a, &c, writing{template: c.Prompt, kind: "image", model: "m"})
	if !errors.Is(err, radiance.ErrRefused) || asked != 1 || len(*sent) != 0 {
		t.Fatalf("a refusal asked %d times and %d local: %v", asked, len(*sent), err)
	}
	if got := unwrittenStatus(unwritten(err)); !strings.Contains(got, "Refused") {
		t.Errorf("Dream says %q", got)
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
		s, a, sent := fakeChat(t, test.state, test.replies...)
		c := card{Prompt: "A new idea exploring a new concept.", Inputs: json.RawMessage(`{}`)}
		if s.writeIdea(t.Context(), a, &c, writing{template: c.Prompt, kind: "image", model: "m", excluded: []string{"clown"}}) == nil || len(*sent) != test.asked {
			t.Errorf("%s: the writer should report no idea after %d chats, asked %d", test.name, test.asked, len(*sent))
		}
	}
	s := &service{}
	c := card{Prompt: "A new idea exploring a new concept."}
	if s.writeIdea(t.Context(), store.Account{}, &c, writing{template: c.Prompt}) == nil {
		t.Error("without an assistant the writer should report no idea")
	}
}

func TestWriterHistoryKeepsRecentTitlesAndRepeatedTags(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	w := writing{project: &project{ID: 1}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, title := range []string{"Harbour", "Clown", "Harbour", "Pier", "Market", "Bridge", "Kite", "Glitch", "Echo", "Twin"} {
			var card, job, media int64
			// Not My Taste and plain dislikes (skip) steer the writer away, as does a recent Too Similar;
			// glitches say nothing of taste.
			reason := map[string]string{"Clown": "taste", "Kite": "skip", "Glitch": "glitch", "Echo": "similar", "Twin": "similar"}[title]
			decided := int64(i)
			if title == "Twin" {
				decided = time.Now().UnixMilli()
			}
			// A More Like This idea is as recent as any other.
			source := "explore"
			if title == "Pier" {
				source = "steer"
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at,source,pass_reason,inputs)
				VALUES (?,'single','image','decided',?,'fixture',0,?,?,?,json_object('title',?)) RETURNING id`, a.ID, "idea "+title, decided, source, reason, title).Scan(&card); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,'image','m','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,title,caption,tags)
				VALUES (?,'image','x',1,1,0,'image/png','p','m',0,?,?,?,'["Fog"]') RETURNING id`, a.ID, job, title, "A "+title+" at dusk").Scan(&media); err != nil {
				return err
			}
			choice := "keep"
			if reason != "" {
				choice = "pass"
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
				return err
			}
		}
		return builder{tx: tx, ctx: ctx, account: a}.history(&w)
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(w.disliked, ",") != "Twin,Kite,Clown" || strings.Join(w.titles, ",") != "Twin,Echo,Glitch,Kite,Bridge,Market,Pier,Harbour,Clown,Harbour" {
		t.Errorf("history should hold the latest ideas' titles and those passed on: %v, %v", w.titles, w.disliked)
	}
	if strings.Join(w.motifs, ",") != "fog" || len(w.recent) != 10 {
		t.Errorf("history should hold repeated tags and recent ideas: %+v", w)
	}
}

func TestFitModelParamsProtectsGuidanceAndScalesSize(t *testing.T) {
	t.Parallel()
	moss := queue.Capabilities{DefaultSize: "1536x1536", SizeMultiple: 16, GuidanceRange: []float64{2.5, 4}}
	params := map[string]any{"guidance_scale": 0.0, "size": "832x1248"}
	fitModelParams(params, moss, true)
	if _, set := params["guidance_scale"]; set {
		t.Fatalf("out-of-range guidance should be cleared, got %v", params["guidance_scale"])
	}
	w, h := radiance.Size(params["size"].(string))
	if w*h < 1800000 || w >= h {
		t.Fatalf("expected portrait size scaled to ~1536x1536 pixel budget, got %s", params["size"])
	}
	noct := queue.Capabilities{DefaultSize: "1024x1536", SizeMultiple: 32, GuidanceRange: []float64{1, 1}}
	params = map[string]any{"guidance_scale": 3.0, "size": "1248x1872"}
	fitModelParams(params, noct, true)
	if _, set := params["guidance_scale"]; set {
		t.Fatalf("CFG 3 should not leak onto CFG-1 model, got %v", params["guidance_scale"])
	}
	w, h = radiance.Size(params["size"].(string))
	if w%32 != 0 || h%32 != 0 || w >= h {
		t.Fatalf("expected portrait multiple-of-32 size, got %s", params["size"])
	}
}

func TestParseAspectAndOverlap(t *testing.T) {
	t.Parallel()
	if r, ok := parseAspect("2:3"); !ok || r < 0.66 || r > 0.67 {
		t.Fatalf("parseAspect(2:3) = %v, %v", r, ok)
	}
	if r, ok := parseAspect("landscape"); !ok || r != 1.5 {
		t.Fatalf("parseAspect(landscape) = %v, %v", r, ok)
	}
	if _, ok := parseAspect("bogus"); ok {
		t.Fatal("parseAspect(bogus) should fail")
	}
	a := normalised("A sunlit stone courtyard with ivy climbing old arches and warm afternoon shadows")
	b := normalised("A sunlit stone courtyard with ivy climbing weathered arches and warm afternoon shadows")
	if got := prompts.Overlap(a, b, ""); got < 0.55 {
		t.Fatalf("near-duplicate overlap = %v, want >= 0.55", got)
	}
}

func TestWriterBriefTakesTheLatestChatNotes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var w writing
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "CREATE TABLE taste_notes(id INTEGER PRIMARY KEY, account_id INTEGER, text TEXT, created_at INTEGER)"); err != nil {
			return err
		}
		for _, text := range []string{"Loves trams", "No text in images", "More rainy streets"} {
			if _, err := tx.ExecContext(ctx, "INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,?,0)", a.ID, text); err != nil {
				return err
			}
		}
		return builder{s: &service{Taste: tasted(db, nil)}, tx: tx, ctx: ctx, account: a, steering: taste.Steering{On: true}}.history(&w)
	})
	if err != nil {
		t.Fatal(err)
	}
	user := w.messages(store.Account{}, "")[1].Content
	if !strings.Contains(user, "- More rainy streets\n- No text in images") || strings.Contains(user, "Loves trams") {
		t.Errorf("the brief should carry the latest 2 notes: %s", user)
	}
}

func TestWriteChangeAppliesTheTemplateToTheSourcePrompt(t *testing.T) {
	t.Parallel()
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A lantern in fog at dawn."}`)
	w := writing{kind: "image", model: "editor", mode: "edit", change: "Move it to another time of day.", source: "A lantern in fog."}
	c := card{Prompt: "A lantern in fog.\nChange: Another time of day."}
	if err := s.writeChange(t.Context(), a, &c, w); err != nil || c.Prompt != "A lantern in fog at dawn." {
		t.Fatalf("the written change should replace the template: %q", c.Prompt)
	}
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "Change: Move it to another time of day.") || !strings.Contains((*sent)[0], "edits the source image") {
		t.Fatalf("the writer should be given the change and the mode: %v", *sent)
	}
	unchanged, a, _ := fakeChat(t, "resident", `{"prompt":"a lantern in fog"}`)
	if err := unchanged.writeChange(t.Context(), a, &c, w); !errors.Is(err, radiance.ErrUnusable) {
		t.Fatalf("a reply that changes nothing should fail the change: %v", err)
	}
}

func TestWriteSeriesMovesEachShotOnItsOwn(t *testing.T) {
	t.Parallel()
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A dancer in a red dress in a jazz club at midnight."}`, `{"prompt":"A dancer in a red dress in a diner."}`, "no")
	w := writing{kind: "image", model: "editor", mode: "recreate", source: "A dancer in a red dress.",
		shots: []string{"Move the scene to a jazz club, midnight.", "Move the scene to a diner, the small hours."}}
	c := withInputs(card{}, inputs{Prompts: []string{"first", "second"}})
	err := s.writeSeries(t.Context(), a, &c, w)
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if err != nil || !slices.Equal(in.Prompts, []string{"A dancer in a red dress in a jazz club at midnight.", "A dancer in a red dress in a diner."}) {
		t.Fatalf("each written shot should replace its own prompt: %q %v", in.Prompts, err)
	}
	if len(*sent) != 2 || !strings.Contains((*sent)[1], "a diner") || strings.Contains((*sent)[1], "jazz club") {
		t.Fatalf("each shot should be written with its own place alone: %v", *sent)
	}
	if err := s.writeSeries(t.Context(), a, &c, w); !errors.Is(err, radiance.ErrUnusable) {
		t.Fatalf("a shot the writer can't write should fail the series: %v", err)
	}
}

// h3Prompt is a motion prompt as the writer writes it for MiniMax H3, and h3Reply the writer's reply.
const h3Prompt = `integrated_multimodal_description: [Shot 1] Live-action, handheld, a medium shot of the woman in black leggings and a cropped gray hoodie shown in <Picture 1>, mid-stride on a wet beach boardwalk at dawn; the camera tracks beside her with small amplitude at medium speed as she slows to a stop at the railing. [Shot 2] At 00:04.000, the camera cuts to a close-up of her face as she catches her breath and turns to someone just out of frame; the woman with a bright, breathless voice (S1) says: <d>[English] One more lap, then coffee.</d>

overall_soundscape: Waves break below the boardwalk, her trainers slap the wet boards and gulls call overhead.

non_diegetic_music: N/A`

var h3Reply = written(h3Prompt)

// written is a writer's reply holding prompt.
func written(prompt string) string {
	reply, _ := json.Marshal(map[string]string{"hook": "a storm coming", "prompt": prompt})
	return string(reply)
}

func TestWriteClipWritesTheMotionPromptForTheModel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a, sent := fakeChat(t, "resident", h3Reply)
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
	cards := map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true, Length: &queue.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	c := card{Kind: "video", Source: "animate", Prompt: "photo of a woman running on a boardwalk", Inputs: json.RawMessage(`{"model":"h3"}`),
		clip: clipWriting{opening: image, theme: "Cut once to reveal."}}
	s.writeClip(ctx, a, &c, cards, 8, "sometimes")
	if !strings.HasPrefix(c.Prompt, motion.H3FirstFrame+"\n\nintegrated_multimodal_description: [Shot 1]") || !strings.HasSuffix(c.Prompt, "non_diegetic_music: N/A") {
		t.Fatalf("an H3 clip should take the written sections after one first-frame line, with nothing after its music:\n%s", c.Prompt)
	}
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "A woman in black leggings runs") || !strings.Contains((*sent)[0], "Theme: Cut once to reveal.") ||
		!strings.Contains((*sent)[0], "lip-synced") || !strings.Contains((*sent)[0], "The clip lasts 8 seconds") {
		t.Fatalf("the writer should be given the picture, the theme, the model's sound and the clip's length: %v", *sent)
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Params["seconds"] != "8" {
		t.Fatalf("the card should keep the length the writer paced: %+v", in.Params)
	}

	// Without a theme an animate card whose writer fails returns false rather than falling back to
	// a static still-image prompt via Unwritten.
	c = card{Kind: "video", Source: "animate", Prompt: "photo of a woman running on a boardwalk", Inputs: json.RawMessage(`{"model":"h3"}`), clip: clipWriting{opening: image, excluded: []string{"gulls"}}}
	if s.writeClip(ctx, a, &c, cards, 5, "off") == nil {
		t.Fatalf("a failed animate writeClip should return false rather than queuing a static prompt: %q", c.Prompt)
	}
	if strings.Contains(c.Prompt, "Continuing directly from <Picture 1>") {
		t.Fatalf("a failed animate card must not wrap its still-image prompt with Unwritten:\n%s", c.Prompt)
	}

	// On an extend card (whose source prompt is already motion), a second rejected cut reports
	// false so propose drops it, while keeping the Unwritten continuation led by the picture.
	c = card{Kind: "video", Source: "extend", Prompt: motion.H3FirstFrame + "\n\n" + h3Prompt, Inputs: json.RawMessage(`{"model":"h3"}`), clip: clipWriting{opening: image}}
	if s.writeClip(ctx, a, &c, cards, 8, "sometimes") == nil {
		t.Fatal("a rejected extend writeClip should return false")
	}
	if !strings.HasPrefix(c.Prompt, motion.H3FirstFrame+"\n\nintegrated_multimodal_description: [Shot 1] Continuing directly from <Picture 1>") ||
		strings.Count(c.Prompt, motion.H3FirstFrame) != 1 || strings.Contains(c.Prompt, "cuts to") {
		t.Fatalf("an unwritten H3 extend clip should continue from its picture in one take:\n%s", c.Prompt)
	}

	// Remastering a non-H3 clip onto H3 adapts its plain-prose prompt into H3's sections.
	sRem, aRem, sentRem := fakeChat(t, "resident", written(`integrated_multimodal_description: [Shot 1] Live-action, a medium shot of the woman shown in <Picture 1> walking down the pier.

overall_soundscape: Footsteps on timber and distant gulls.

non_diegetic_music: N/A`))
	if err := library.Migrate(ctx, sRem.Store); err != nil {
		t.Fatal(err)
	}
	rem := card{Kind: "video", Source: "remaster", Prompt: "She walks down the timber pier as gulls call overhead.",
		Inputs: json.RawMessage(`{"model":"h3","referenceIds":[1]}`)}
	sRem.writeRemasterPrompt(ctx, aRem, &rem, "ltx-2.5", nil)
	if len(*sentRem) != 1 || !strings.HasPrefix(rem.Prompt, motion.H3FirstFrame+"\n\nintegrated_multimodal_description: [Shot 1]") {
		t.Fatalf("remastering LTX onto H3 should adapt the prompt to H3 format: chats=%d prompt=%q", len(*sentRem), rem.Prompt)
	}

	// Taste Always phrases must not corrupt H3's trailing non_diegetic_music section.
	always := taste.Steering{Always: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "35mm film grain", Always: true}}}}
	completed := completePrompt(always, motion.H3FirstFrame+"\n\n"+h3Prompt)
	if !strings.HasSuffix(completed, "non_diegetic_music: N/A") || !strings.Contains(strings.Split(completed, "overall_soundscape:")[0], "35mm film grain") {
		t.Fatalf("completePrompt corrupted H3 sections:\n%s", completed)
	}

	s, a, sent = fakeChat(t, "resident", h3Reply)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c = card{Kind: "video", Source: "explore", Prompt: "A woman runs along a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	s.writeClip(ctx, a, &c, cards, 8, "sometimes")
	if !strings.HasPrefix(c.Prompt, "integrated_multimodal_description: [Shot 1]") || len(*sent) != 1 ||
		!strings.Contains((*sent)[0], `openingScene`) || !strings.Contains((*sent)[0], "receives only your prompt") ||
		!strings.Contains((*sent)[0], "Lean toward this energy") || !strings.Contains(string(c.Inputs), `"motion"`) {
		t.Fatalf("a new idea's clip opens on its scene, without a first-frame line:\n%s\n%v", c.Prompt, *sent)
	}

	// A reply that leads with the writer's planning is never the prompt: it is asked again, and only
	// the sections the format requires are kept.
	planning := "I need craft prompt only three sections ~250 words. Should analyze image and plan.\n\n"
	s, a, sent = fakeChat(t, "resident", planning+h3Prompt, written(planning+h3Prompt))
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c = card{Kind: "video", Source: "explore", Prompt: "A woman runs along a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	s.writeClip(ctx, a, &c, cards, 8, "sometimes")
	if c.Prompt != h3Prompt || len(*sent) != 2 || !strings.Contains((*sent)[1], "no JSON object") {
		t.Fatalf("a clip should take only the written sections, asking again after a reply without them:\n%s\n%d chats", c.Prompt, len(*sent))
	}

	c = card{Kind: "video", Source: "explore", Prompt: "A woman runs along a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	(&service{}).writeClip(ctx, a, &c, cards, 8, "sometimes")
	if c.Prompt != "A woman runs along a wet boardwalk at dawn." {
		t.Fatalf("without a chat model the clip keeps its prompt: %q", c.Prompt)
	}
}

// The writer loads up to two offered LoRAs only where it chooses them, never two doing one job.
func TestWriterChoosesAnOfferedLoRAOnlyWhereItFits(t *testing.T) {
	t.Parallel()
	offered := []lora{{Name: "ink", Weight: .8}, {Name: "glow", Weight: 1}, {Name: "grain", Weight: .5}}
	known := library.LoRAs{"ink": {Description: "line drawing", Role: library.RoleStyle}, "grain": {Role: library.RoleStyle}, "glow": {Role: library.RoleEnhancer}}
	for reply, want := range map[string]string{
		`{"prompt":"An ink drawing of a heron.","loras":["ink"]}`:                `[{"name":"ink","weight":0.8}]`,
		`{"prompt":"An ink drawing of a heron.","loras":["ink","glow"]}`:         `[{"name":"ink","weight":0.8},{"name":"glow","weight":1}]`,
		`{"prompt":"An ink drawing of a heron.","loras":["ink","grain"]}`:        `[{"name":"ink","weight":0.8}]`,
		`{"prompt":"An ink drawing of a heron.","loras":["ink","glow","grain"]}`: `[{"name":"ink","weight":0.8},{"name":"glow","weight":1}]`,
		`{"prompt":"A lighthouse in a storm.","loras":[]}`:                       "null",
		`{"prompt":"A lighthouse in a storm.","loras":["unknown"]}`:              "null",
	} {
		s, a, sent := fakeChat(t, "resident", reply)
		w := writing{template: "A new idea.", kind: "image", model: "m", offered: offered, known: known}
		c := card{Prompt: w.template, Inputs: json.RawMessage(`{}`)}
		if err := s.writeIdea(t.Context(), a, &c, w); err != nil {
			t.Fatal("the writer should report the written idea")
		}
		var in inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if got, _ := json.Marshal(in.Params["loras"]); string(got) != want {
			t.Errorf("%s: loras %s, want %s", reply, got, want)
		}
		if !strings.Contains((*sent)[0], "ink (Ink: line drawing;") || !strings.Contains((*sent)[0], "none where none fits") {
			t.Errorf("the writer should be offered the LoRAs with what they do: %s", (*sent)[0])
		}
	}
}

// A written idea is one picture of one moment: a layout or a list goes back to the writer, unless a
// project's brief asks for that layout; ordinary scenes that share the words stay.
func TestWriterRejectsCollagesAndLists(t *testing.T) {
	t.Parallel()
	w := writing{}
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
		if got := w.problem(prompt) != ""; got != rejected {
			t.Errorf("%q: rejected %v, want %v (%s)", prompt, got, rejected, w.problem(prompt))
		}
	}
	comic := writing{project: &project{Brief: brief{Description: "A four-panel comic strip about a lighthouse cat."}}}
	if problem := comic.problem("Four panels: a cat climbs, slips, dangles and naps."); problem != "" {
		t.Errorf("a brief that asks for panels should get them: %s", problem)
	}
}

// A taste idea makes up whoever it shows, unlike those saved.
func TestTasteIdeasMakeUpNewPeople(t *testing.T) {
	t.Parallel()
	w := writing{template: "A new idea from a liked prompt.", kind: "image", model: "m", basis: "A potter", saved: []string{"a tall man with a beard"}}
	messages := w.messages(store.Account{}, "")
	asked := messages[0].Content + messages[1].Content
	for _, want := range []string{"make up someone new", "a tall man with a beard"} {
		if !strings.Contains(asked, want) {
			t.Errorf("the writer should be told %q: %s", want, asked)
		}
	}
}

func TestLoveCardsPersistInputsAndMotionPlans(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a, sent := fakeChat(t, "resident",
		`{"prompt":"A golden lantern on a quiet jetty at dusk."}`,
		`{"prompt":"A lantern swaying beside wet timber pilings."}`,
		h3Reply)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	var imgCardID, clipCardID, clipMediaID int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,source,inputs)
			VALUES (?,'pair',2,'image','pending','a lantern','love',0,'love','{}') RETURNING id`, a.ID).Scan(&imgCardID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings,title)
			VALUES (?,'video','y',768,1152,5,'video/mp4','the lantern sways','h3',0,'star','{"size":"768x1152"}','Swaying Lantern') RETURNING id`, a.ID).Scan(&clipMediaID); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,source,source_id,inputs)
			VALUES (?,'pair',2,'video','pending','the lantern sways','love',0,'love',?,json_object('sourceMedia',?)) RETURNING id`, a.ID, clipMediaID, clipMediaID).Scan(&clipCardID)
	}); err != nil {
		t.Fatal(err)
	}
	readInputs := func(id int64) json.RawMessage {
		t.Helper()
		var raw string
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT inputs FROM dream_cards WHERE id=?", id).Scan(&raw)
		}); err != nil {
			t.Fatal(err)
		}
		return json.RawMessage(raw)
	}

	imgCard := card{ID: imgCardID, Kind: "image", Members: 2, Source: "love", Prompt: "a lantern", Inputs: json.RawMessage(`{}`)}
	if err := s.writeLovePrompts(ctx, a, &imgCard, []string{"m1", "m2"}, taste.Steering{}); err != nil {
		t.Fatal(err)
	}
	if got := labels(imgCard); !slices.Equal(got, []string{"", ""}) {
		t.Fatalf("a side was labelled with its model's ID: %q", got)
	}
	callsAfterFirst := len(*sent)
	if callsAfterFirst != 2 {
		t.Fatalf("writeLovePrompts sent %d calls, want 2", callsAfterFirst)
	}
	// Reloading from SQLite and retrying must not re-run the LLM.
	imgReloaded := card{ID: imgCardID, Kind: "image", Members: 2, Source: "love", Prompt: "a lantern", Inputs: readInputs(imgCardID)}
	if err := s.writeLovePrompts(ctx, a, &imgReloaded, []string{"m1", "m2"}, taste.Steering{}); err != nil {
		t.Fatal(err)
	}
	if len(*sent) != callsAfterFirst {
		t.Fatalf("retry re-ran LLM for love image card: %d -> %d", callsAfterFirst, len(*sent))
	}

	clipCard := card{ID: clipCardID, Kind: "video", Members: 2, Source: "love", SourceID: &clipMediaID, Prompt: "the lantern sways", Inputs: readInputs(clipCardID)}
	cards := map[string]queue.Capabilities{"h3": {Kind: "video"}}
	if err := s.writeLoveClip(ctx, a, &clipCard, []string{"h3"}, cards, 5, "never", leaning{}); err != nil {
		t.Fatal(err)
	}
	callsAfterClip := len(*sent)
	if callsAfterClip != callsAfterFirst+1 {
		t.Fatalf("writeLoveClip sent %d calls, want 1", callsAfterClip-callsAfterFirst)
	}
	clipReloaded := card{ID: clipCardID, Kind: "video", Members: 2, Source: "love", SourceID: &clipMediaID, Prompt: "the lantern sways", Inputs: readInputs(clipCardID)}
	if err := s.writeLoveClip(ctx, a, &clipReloaded, []string{"h3"}, cards, 5, "never", leaning{}); err != nil {
		t.Fatal(err)
	}
	if len(*sent) != callsAfterClip {
		t.Fatalf("retry re-ran LLM for love clip card: %d -> %d", callsAfterClip, len(*sent))
	}
	plans, err := s.recentClips(ctx, a.ID)
	if err != nil || len(plans) != 1 {
		t.Fatalf("recentClips should read persisted love-clip motion plan: plans=%+v err=%v", plans, err)
	}
}

// A love card's takes keep to the models its project allows, until the project is archived.
func TestLoveTakesKeepToTheirProjectsModels(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a, _ := fakeChat(t, "resident", `{"prompt":"A lantern swaying beside wet timber pilings."}`)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	for _, archived := range []bool{false, true} {
		c := card{Kind: "image", Members: 2, Source: "love", Prompt: "a lantern", ProjectID: new(int64)}
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,enabled,archived)
				VALUES (?,?,'a reef','','','{"constraints":{"models":["theirs"]}}',1,?) RETURNING id`, a.ID, fmt.Sprint("Reef ", archived), archived).Scan(c.ProjectID)
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.writeLovePrompts(ctx, a, &c, []string{"m1", "theirs"}, taste.Steering{}); err != nil {
			t.Fatal(err)
		}
		var in inputs
		_ = json.Unmarshal(c.Inputs, &in)
		others := slices.ContainsFunc(in.Sides, func(x side) bool { return x.Model != "theirs" })
		if len(in.Sides) != 2 || others != archived {
			t.Errorf("archived %v: the takes run on %+v", archived, in.Sides)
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

	// Video writeIdea receives both the video model's prompting guide and full LoRA metadata + guides,
	// and never force-attaches an offered LoRA when the writer returns [].
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A ferryman poles a skiff through reeds at first light.","loras":[]}`)
	seedLoRAs(t, s.Store)
	c := card{Prompt: "A new idea.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	w := writing{
		template: c.Prompt,
		kind:     "video",
		model:    "h3",
		offered:  []lora{{Name: "ink_wash", Weight: 0.8}},
	}
	if err := s.writeIdea(ctx, a, &c, w); err != nil {
		t.Fatal("writeIdea should succeed")
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if len(stackOf(in.Params["loras"])) != 0 {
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

	// writeChange passes loaded LoRA details and prompting guides to the change writer.
	s, a, sent = fakeChat(t, "resident", `{"prompt":"A ferryman poles a skiff through misty reeds in sumi ink."}`)
	seedLoRAs(t, s.Store)
	c = card{Prompt: "template", Inputs: json.RawMessage(`{"params":{"loras":[{"name":"ink_wash","weight":0.8}]}}`)}
	s.writeChange(ctx, a, &c, writing{
		kind:   "image",
		model:  "m",
		mode:   "recreate",
		change: "Add morning mist.",
		source: "A ferryman poles a skiff through reeds.",
		loras:  []string{"ink_wash"},
	})
	for _, want := range []string{"sumi ink, brushwork", "Describe ink bleeds on cold-press paper.", "Keep backgrounds spare with high contrast."} {
		if !strings.Contains((*sent)[0], want) {
			t.Errorf("writeChange prompt missing %q:\n%s", want, (*sent)[0])
		}
	}

	// A clip written again names the LoRAs it runs with once, however many it had before.
	one, _ := json.Marshal(map[string]any{"prompt": h3Prompt, "loras": []string{"ink_wash"}})
	two, _ := json.Marshal(map[string]any{"prompt": h3Prompt, "loras": []string{"ink_wash", "slow_pan"}})
	s, a, _ = fakeChat(t, "resident", string(one), string(two))
	seedLoRAs(t, s.Store)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'loras','slow_pan','Slow Pan','A pan','{"role":"motion"}',0,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	c = card{Kind: "video", Source: "animate", Reason: "Animating an image you liked", Prompt: "a ferryman in reeds", Inputs: json.RawMessage(`{"model":"h3"}`),
		clip: clipWriting{theme: "Cut once.", offered: []lora{{Name: "ink_wash", Weight: 0.7}, {Name: "slow_pan", Weight: 0.7}}}}
	for _, want := range []string{" with the Ink Wash LoRA", " with the Ink Wash and Slow Pan LoRAs"} {
		if err := s.writeClip(ctx, a, &c, map[string]queue.Capabilities{"h3": {Kind: "video"}}, 8, "off"); err != nil || c.Reason != "Animating an image you liked"+want {
			t.Errorf("the reason is %q, want it to end %q: %v", c.Reason, want, err)
		}
	}

	// writeClip passes offered LoRA metadata + guides, attaches chosen LoRAs and drops unchosen ones.
	replyWithLoRA, _ := json.Marshal(map[string]any{"prompt": h3Prompt, "loras": []string{"ink_wash"}})
	replyNoLoRA, _ := json.Marshal(map[string]any{"prompt": h3Prompt, "loras": []string{}})
	cards := map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true, Length: &queue.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	for _, tc := range []struct {
		name  string
		reply string
		want  []string
	}{
		{"chosen", string(replyWithLoRA), []string{"ink_wash"}},
		{"dropped", string(replyNoLoRA), nil},
	} {
		s, a, sent := fakeChat(t, "resident", tc.reply)
		seedLoRAs(t, s.Store)
		c := card{
			Kind:   "video",
			Source: "animate",
			Reason: "Animating an image you liked",
			Prompt: "a ferryman in reeds",
			Inputs: json.RawMessage(`{"model":"h3"}`),
			clip:   clipWriting{theme: "Cut once.", offered: []lora{{Name: "ink_wash", Weight: 0.7}}},
		}
		if s.writeClip(ctx, a, &c, cards, 8, "off") != nil {
			t.Fatalf("%s: writeClip should succeed", tc.name)
		}
		var in inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if got := names(stackOf(in.Params["loras"])); !slices.Equal(got, tc.want) {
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

func TestWriteClipResetsLongSecondsOnFallbackAndIsolatesLoveTake2(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	// Fallback when writeClip fails must reset long rolling-window seconds to single-window default.
	s, a, _ := fakeChat(t, "resident", "not json", "still not json")
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	longCard := map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true, Length: &queue.VideoLength{MinFrames: 49, MaxFrames: 241, MaxLongFrames: 1200, FrameStep: 8, FPS: 24}}}
	c := card{Kind: "video", Source: "animate", Prompt: "a lantern sways", Inputs: json.RawMessage(`{"model":"h3","params":{"seconds":"30"}}`)}
	if s.writeClip(ctx, a, &c, longCard, 8, "off") == nil {
		t.Fatal("writeClip should report false when the writer fails")
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Params["seconds"] != "8" {
		t.Fatalf("failed writeClip must reset long seconds to single-window default, got %v", in.Params["seconds"])
	}

	// writeLoveClip must keep take 2's long seconds in Sides[1].Params without leaking into shared Params or take 1.
	longReply := written(h3Prompt)
	s, a, _ = fakeChat(t, "resident", longReply)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	var clipID, cardID int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings,title)
			VALUES (?,'video','y',768,1152,5,'video/mp4','the lantern sways','h3',0,'star','{"size":"768x1152","seconds":5}','Swaying Lantern') RETURNING id`, a.ID).Scan(&clipID); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,source,source_id,inputs)
			VALUES (?,'pair',2,'video','pending','the lantern sways','love',0,'love',?,json_object('sourceMedia',?)) RETURNING id`, a.ID, clipID, clipID).Scan(&cardID)
	}); err != nil {
		t.Fatal(err)
	}
	// Run until take 2 rolls a long clip (35% chance on "often") on a single-window long model and
	// verify take 1 stays at 5s.
	singleWindowLong := map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true, Length: &queue.VideoLength{MinFrames: 49, MaxFrames: 1200, MaxLongFrames: 1200, FrameStep: 8, FPS: 24}}}
	sawLong := false
	for range 40 {
		loveCard := card{ID: cardID, Kind: "video", Members: 2, Source: "love", SourceID: &clipID, Prompt: "the lantern sways", Inputs: json.RawMessage(`{}`)}
		if err := s.writeLoveClip(ctx, a, &loveCard, []string{"h3"}, singleWindowLong, 8, "often", leaning{}); err != nil {
			t.Fatal(err)
		}
		var loveIn inputs
		_ = json.Unmarshal(loveCard.Inputs, &loveIn)
		if _, leaked := loveIn.Params["seconds"]; leaked {
			t.Fatalf("writeLoveClip must never overwrite shared in.Params[seconds]: %+v", loveIn.Params)
		}
		if len(loveIn.Sides) != 2 {
			t.Fatalf("expected two sides with isolated seconds: %+v", loveIn.Sides)
		}
		if loveIn.Sides[0].Params["seconds"] != "5" {
			t.Fatalf("take 1 must preserve original clip length 5s, got %+v", loveIn.Sides[0].Params)
		}
		if sec, ok := number(loveIn.Sides[1].Params["seconds"]); ok && sec >= motion.LongSeconds {
			sawLong = true
			break
		}
	}
	if !sawLong {
		t.Fatal("expected take 2 to roll a long clip within 40 tries on often")
	}
}

func TestExtendRejectsVerbatimRepeatAndReturnsFalseOnFailure(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	// Verbatim repeat of the prior clip's prompt must be rejected on extend, returning false when retries fail.
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A woman walks across a wet boardwalk at dawn."}`, `{"prompt":"A woman walks across a wet boardwalk at dawn."}`)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	cards := map[string]queue.Capabilities{"clip": {Kind: "video", Length: &queue.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	c := card{Kind: "video", Source: "extend", Prompt: "A woman walks across a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"clip"}`)}
	if s.writeClip(ctx, a, &c, cards, 8, "off") == nil {
		t.Fatal("extend writeClip must return false when the writer only repeats the source prompt")
	}
	if len(*sent) != 2 || !strings.Contains((*sent)[1], "repeats the previous clip") {
		t.Fatalf("expected retry rejecting verbatim source prompt repeat: %v", *sent)
	}
}

// A clip never takes a reply with something the person dislikes, however else it reads, while slow
// wording alone in a clip asked to be fast is tidied and used.
func TestAClipWithADislikeFailsWhileASlowOneIsUsed(t *testing.T) {
	t.Parallel()
	cards := map[string]queue.Capabilities{"clip": {Kind: "video", Length: &queue.VideoLength{MinFrames: 1, MaxFrames: 241, FrameStep: 8, FPS: 24}}}
	for reply, want := range map[string]string{
		"A gull slowly lands beside a red umbrella.": "",
		"A gull slowly lands beside a red bench.":    "A gull lands beside a red bench.",
	} {
		s, a, sent := fakeChat(t, "resident", written(reply), written(reply))
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		c := card{Kind: "video", Source: "extend", Prompt: "A woman walks across a wet boardwalk at dawn.", Inputs: json.RawMessage(`{"model":"clip"}`),
			clip: clipWriting{theme: "A fast landing.", avoided: []string{"umbrella"}}}
		err := s.writeClip(t.Context(), a, &c, cards, 8, "off")
		if len(*sent) != 2 || errors.Is(err, radiance.ErrUnusable) != (want == "") || want != "" && (err != nil || c.Prompt != want) {
			t.Errorf("%q: got %q, %v after %d asks, want %q", reply, c.Prompt, err, len(*sent), want)
		}
	}
}

func TestDreamRespectsDislikesInClipsProblemsAndUsable(t *testing.T) {
	t.Parallel()
	ctx := t.Context()

	// writing.problem rejects soft dislikes unless the project brief asks for them.
	w := writing{avoided: []string{"low angle"}}
	if got := w.problem("A low-angle shot of a cyclist."); !strings.Contains(got, `"low angle"`) {
		t.Errorf("problem should reject soft-disliked phrase, got %q", got)
	}
	w.project = &project{Brief: brief{Description: "Low angle street photography"}}
	if got := w.problem("A low-angle shot of a cyclist."); got != "" {
		t.Errorf("project brief asking for a soft-disliked phrase should be allowed, got %q", got)
	}

	// usable filters Never unconditionally, skips soft dislikes when clean bases exist,
	// and falls back to soft-disliked bases rather than starving.
	steering := taste.Steering{
		On:       true,
		Never:    taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats", Never: true}}},
		Dislikes: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "low angle"}}},
	}
	b := builder{steering: steering}
	mixed := b.usable([]base{
		{id: 1, prompt: "A sailor in a hat"},
		{id: 2, prompt: "A low-angle view of a pier"},
		{id: 3, prompt: "A lantern on a quiet pier"},
	})
	if len(mixed) != 1 || mixed[0].id != 3 {
		t.Fatalf("usable should prefer non-disliked bases: %+v", mixed)
	}
	onlyDisliked := b.usable([]base{
		{id: 1, prompt: "A sailor in a hat"},
		{id: 2, prompt: "A low-angle view of a pier"},
	})
	if len(onlyDisliked) != 1 || onlyDisliked[0].id != 2 {
		t.Fatalf("usable should fall back to soft-disliked bases rather than starving (never to Never): %+v", onlyDisliked)
	}

	finish := func(s *service, a store.Account, c *card) {
		t.Helper()
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			builder{s: s, tx: tx, ctx: ctx, account: a, kind: "video", steering: steering, rng: seeded()}.finish(c)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	// builder.finish carries Taste lines and soft dislikes to writeClip, which passes brief.Taste
	// and rewrites when a clip mentions a soft-disliked phrase.
	dislikedReply := written("integrated_multimodal_description: [Shot 1] Live-action, a low-angle shot of the woman shown in <Picture 1> walking past.\n\noverall_soundscape: Footsteps.\n\nnon_diegetic_music: N/A")
	s, a, sent := fakeChat(t, "resident", dislikedReply, h3Reply)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c := card{Source: "explore", Prompt: "A woman runs along a boardwalk.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	finish(s, a, &c)
	s.writeClip(ctx, a, &c, map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true}}, 8, "sometimes")
	if len(*sent) != 2 || !strings.Contains((*sent)[0], "Less of: low angle") || !strings.Contains((*sent)[1], `\"low angle\"`) || !strings.Contains((*sent)[1], "which their taste dislikes") || c.Prompt != h3Prompt {
		t.Fatalf("writeClip should pass Taste and rewrite on soft dislikes: %d chats, prompt=%q, sent=%v", len(*sent), c.Prompt, *sent)
	}

	// Soft dislikes already established by the source/brief are allowed in writeClip.
	s2, a2, sent2 := fakeChat(t, "resident", dislikedReply)
	if err := library.Migrate(ctx, s2.Store); err != nil {
		t.Fatal(err)
	}
	c2 := card{Source: "explore", Prompt: "A low-angle view of a woman on a boardwalk.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	finish(s2, a2, &c2)
	if s2.writeClip(ctx, a2, &c2, map[string]queue.Capabilities{"h3": {Kind: "video", Audio: true}}, 8, "sometimes") != nil || len(*sent2) != 1 {
		t.Fatalf("writeClip should allow soft dislikes already in the source prompt: chats=%d", len(*sent2))
	}

	// completePrompt preserves H3 sections even with a single newline before overall_soundscape:.
	always := taste.Steering{Always: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "35mm film grain", Always: true}}}}
	singleNL := "integrated_multimodal_description: [Shot 1] She walks.\noverall_soundscape: Footsteps.\nnon_diegetic_music: N/A"
	if got := completePrompt(always, singleNL); !strings.HasSuffix(got, "non_diegetic_music: N/A") || !strings.Contains(strings.Split(got, "overall_soundscape:")[0], "35mm film grain") {
		t.Fatalf("completePrompt corrupted single-newline H3 sections:\n%s", got)
	}

	// writeRemasterPrompt adapts an H3 prompt leaving H3 even when the source model is unknown,
	// and rejects leftover H3 markers on non-H3 targets.
	sRem, aRem, sentRem := fakeChat(t, "resident",
		written(h3Prompt),
		written("She strides along the wet boardwalk as waves break below and gulls call overhead."))
	if err := library.Migrate(ctx, sRem.Store); err != nil {
		t.Fatal(err)
	}
	rem := card{Kind: "video", Source: "remaster", Prompt: motion.H3FirstFrame + "\n\n" + h3Prompt,
		Inputs: json.RawMessage(`{"model":"writer","referenceIds":[1]}`)}
	sRem.writeRemasterPrompt(ctx, aRem, &rem, "retired-h3", nil)
	if len(*sentRem) != 2 || strings.Contains(rem.Prompt, "integrated_multimodal_description:") || !strings.Contains(rem.Prompt, "wet boardwalk") {
		t.Fatalf("remastering away from H3 should strip H3 markers and retry if kept: chats=%d prompt=%q", len(*sentRem), rem.Prompt)
	}

	// writing.problem rejects prompts that refer back to another prompt.
	if got := (writing{}).problem("The same woman from before walks along the pier."); !strings.Contains(got, "refers to another prompt") {
		t.Errorf("writing.problem should reject RefersBack, got %q", got)
	}
}

// The account's uncensored writer goes before a censored writer-model, only while it is asked for
// and allowed.
func TestWriteIdeaPrefersTheUncensoredWriter(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		access, on bool
		want       string
	}{{true, true, "cloud/text-uncensored"}, {true, false, "cloud/writer"}, {false, true, "cloud/writer"}} {
		s, a, sent := fakeChat(t, "resident", `{"prompt":"A lighthouse keeper repairs a lamp in a storm."}`)
		var used []string
		reply := `{"prompt":"A glassblower shapes a vase at a furnace."}`
		s.WriterModel = "cloud/writer"
		s.Cloud = &plugin.Cloud{Converse: func(_ context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			used = append(used, model)
			return radiance.ChatMessage{Content: reply}, nil
		}}
		s.Assistant = &radiance.Assistant{Model: "cloud/text",
			CloudModels: func(context.Context) ([]radiance.Model, error) {
				return []radiance.Model{{ID: "cloud/text"}, {ID: "cloud/text-uncensored"}}, nil
			},
			CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
				used = append(used, model)
				return reply, nil
			}}
		if err := library.Migrate(t.Context(), s.Store); err != nil {
			t.Fatal(err)
		}
		a.Access.Features = map[string]bool{"cloudModels": true, "uncensoredModels": c.access}
		if c.on {
			if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
				_, err := tx.Exec(`INSERT INTO studio_settings(key,value) VALUES ('work','{"textModelUncensored":"cloud/text-uncensored"}')`)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
		idea := card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
		if s.writeIdea(t.Context(), a, &idea, writing{template: idea.Prompt, kind: "image", model: "m"}) != nil || len(*sent) != 0 || !slices.Equal(used, []string{c.want, c.want}) {
			t.Errorf("access %v, on %v: asked %v and %d local, want %s", c.access, c.on, used, len(*sent), c.want)
		}
	}
}

// Every prompt Dream has written follows the content access of the account it is for.
func TestEveryDreamPromptFollowsItsAccountsAccess(t *testing.T) {
	t.Parallel()
	change := writing{kind: "image", model: "m", mode: "edit", change: "Make it night.", source: "A pier."}
	for name, write := range map[string]func(*service, store.Account){
		"idea": func(s *service, a store.Account) {
			s.writeIdea(t.Context(), a, &card{}, writing{template: "A new idea.", kind: "image", model: "m"})
		},
		"change": func(s *service, a store.Account) { s.writeChange(t.Context(), a, &card{}, change) },
		"wording": func(s *service, a store.Account) {
			c := withInputs(card{}, inputs{Sides: []side{{Label: newWording}}})
			s.writeWording(t.Context(), a, &c, change)
		},
		"series": func(s *service, a store.Account) {
			c := withInputs(card{}, inputs{Prompts: []string{"A pier."}})
			s.writeSeries(t.Context(), a, &c, writing{kind: "image", model: "m", source: "A pier.", shots: []string{"Move it to a park."}})
		},
		"clip": func(s *service, a store.Account) {
			c := card{Kind: "video", Source: "explore", Prompt: "Waves at a pier.", Inputs: json.RawMessage(`{"model":"h3"}`)}
			s.writeClip(t.Context(), a, &c, map[string]queue.Capabilities{}, 5, "off")
		},
		"character": func(s *service, a store.Account) {
			listed, _ := s.Radiance.Catalogue(t.Context(), s.Store, a)
			s.writeCharacter(t.Context(), a, "A tall sailor", pictureMaker{radianceModels: &radianceModels{listed: listed}})
		},
	} {
		for _, allowed := range []bool{false, true} {
			s, a, sent := fakeChat(t, "resident", "no")
			if err := library.Migrate(t.Context(), s.Store); err != nil {
				t.Fatal(err)
			}
			a.Access.Features["uncensoredModels"] = allowed
			write(s, a)
			if len(*sent) == 0 || !strings.Contains((*sent)[0], prompts.Content(allowed)) || strings.Contains((*sent)[0], prompts.Content(!allowed)) {
				t.Errorf("%s with uncensored models %t doesn't follow its account: %v", name, allowed, *sent)
			}
		}
	}
}

// Dream's writer reads a model's guide for the kind of run it writes.
func TestTheWriterReadsTheGuideForItsRun(t *testing.T) {
	t.Parallel()
	for want, w := range map[string]writing{"image": {kind: "image", mode: "remake"}, "edit": {kind: "image", mode: "edit"}, "video": {kind: "video"}} {
		if got := w.run().Kind; got != want {
			t.Errorf("a %s %s reads the guide for %q, want %q", w.kind, w.mode, got, want)
		}
	}
}
