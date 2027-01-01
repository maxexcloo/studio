package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A chat's run is a group for each model, yet models that share a prompting guide share one
// adaptation of each prompt, even asked for at once; another guide or run has its own.
func TestAChatsModelsShareTheirGuidesAdaptation(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	if err := records.Import(t.Context(), s.Store, []records.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Tags", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.PoolModel, Name: "Tags Too", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.InpaintModel, Name: "Prose", Data: []byte(`{"instruction":"Write prose."}`)},
	}); err != nil {
		t.Fatal(err)
	}
	var asked atomic.Int32
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		asked.Add(1)
		return radiance.ChatMessage{Role: "assistant", Content: `{"text":"gum tree, dusk"}`}, nil
	}
	adapt := func(set int64, models ...string) int32 {
		t.Helper()
		asked.Store(0)
		var wg sync.WaitGroup
		for i, model := range models {
			wg.Go(func() {
				job := jobs.Job{ID: set*10 + int64(i), GroupID: set*10 + int64(i), SetID: &set, Origin: "chat", Kind: "image", Model: model, Enhance: settings.EnhanceGuides}
				params := map[string]json.RawMessage{"prompt": json.RawMessage(`"a gum tree at dusk"`)}
				if adapted, err := s.Enhance(t.Context(), a, &job, params); err != nil || !adapted || string(params["prompt"]) != `"gum tree, dusk"` {
					t.Errorf("%s adapted %t to %s: %v", model, adapted, params["prompt"], err)
				}
			})
		}
		wg.Wait()
		return asked.Load()
	}
	if got := adapt(1, radiancefake.ImageModel, radiancefake.PoolModel, radiancefake.ImageModel); got != 1 {
		t.Errorf("one guide took %d rewrites, want 1", got)
	}
	if got := adapt(1, radiancefake.PoolModel, radiancefake.InpaintModel); got != 1 {
		t.Errorf("another guide in the run took %d rewrites, want 1", got)
	}
	if got := adapt(2, radiancefake.ImageModel); got != 1 {
		t.Errorf("another run took %d rewrites, want 1", got)
	}
}

// A cloud text model rewrites several of a run's prompts at once, and a Radiance one a prompt at a time.
func TestOnlyACloudWriterRewritesSideBySide(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{}, nil
	}
	if got := s.rewriters(t.Context(), a); got != cloudRewrites {
		t.Errorf("a cloud writer rewrites %d at once, want %d", got, cloudRewrites)
	}
	a.Access.Features["cloudModels"] = false
	if got := s.rewriters(t.Context(), a); got != 1 {
		t.Errorf("a Radiance writer rewrites %d at once, want 1", got)
	}
}

// A comparison's sides share one rewrite whatever their LoRAs and strengths, unless the Library says
// how to prompt one of them, which its writer is told.
func TestAComparisonsLoRAsShareARewriteUnlessTheyGuideIt(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	if err := records.Import(t.Context(), s.Store, []records.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Tags", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "loras", ID: "grain", Name: "Grain", Data: []byte(`{}`)},
		{Kind: "loras", ID: "ink", Name: "Ink", Data: []byte(`{"guidance":"Name the paper."}`)},
		{Kind: "loras", ID: "ink-2", Name: "Ink 2", Data: []byte(`{"guidance":"Name the paper."}`)},
		{Kind: "loras", ID: "wash", Name: "Wash", Data: []byte(`{"triggers":["w4sh"]}`)},
		{Kind: "loras", ID: "clay", Name: "Clay", Data: []byte(`{}`)},
		{Kind: "guides", ID: "clay", Name: "Clay", Data: []byte(`{"instruction":"Name the glaze."}`)},
	}); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var systems []string
	s.Cloud.Converse = func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		mu.Lock()
		defer mu.Unlock()
		systems = append(systems, messages[0].Content)
		return radiance.ChatMessage{Role: "assistant", Content: fmt.Sprintf(`{"text":"gum tree %d"}`, len(systems))}, nil
	}
	group := int64(0)
	for _, style := range []string{tidyStyle, settings.EnhanceGuides} {
		for name, c := range map[string]struct {
			sides []string
			want  int
			told  string
		}{
			"no guidance":      {sides: []string{`[]`, `["grain:0.5"]`, `["grain:1"]`, `["unknown:1"]`, `["wash:1"]`}, want: 1},
			"one's guidance":   {sides: []string{`["grain:1"]`, `["ink:0.5"]`, `["ink:1","grain:1"]`}, want: 2, told: "Name the paper."},
			"alike guidance":   {sides: []string{`["ink:1"]`, `["ink-2:1"]`}, want: 1, told: "Name the paper."},
			"a guide":          {sides: []string{`["grain:1"]`, `["clay:1"]`}, want: 2, told: "Name the glaze."},
			"unlike guidances": {sides: []string{`["ink:1"]`, `["clay:1"]`}, want: 2, told: "Name the paper."},
		} {
			group++
			systems = nil
			sent := map[string]bool{}
			for i, loras := range c.sides {
				job := jobs.Job{ID: group*10 + int64(i), GroupID: group, Origin: "compare", Kind: "image", Model: radiancefake.ImageModel, Enhance: style}
				params := map[string]json.RawMessage{"prompt": json.RawMessage(`"a gum tree at dusk"`), "loras": json.RawMessage(loras)}
				if _, err := s.Enhance(t.Context(), a, &job, params); err != nil {
					t.Fatalf("%s, %s: %v", style, name, err)
				}
				sent[string(params["prompt"])] = true
			}
			if len(systems) != c.want || len(sent) != c.want {
				t.Errorf("%s, %s: %d rewrites sent %d prompts, want %d", style, name, len(systems), len(sent), c.want)
			}
			all := strings.Join(systems, "\n")
			if !strings.Contains(all, c.told) {
				t.Errorf("%s, %s: the writer wasn't told %q", style, name, c.told)
			}
			for _, unguided := range []string{"grain", "unknown", "wash", "w4sh"} {
				if strings.Contains(all, unguided) {
					t.Errorf("%s, %s: the shared rewrite names %s", style, name, unguided)
				}
			}
		}
	}
}

// A word Taste always includes that a job's request goes against stays out of what its prompt's writer is told,
// whether it only adapts the prompt or adds to it. Never words still hold.
func TestAJobsWriterIsNotToldWhatItsRequestSetsAside(t *testing.T) {
	t.Parallel()
	for _, style := range []string{tidyStyle, "improve:creative"} {
		for name, aside := range map[string][]string{"kept": nil, "set aside": {"Film Grain"}} {
			s, a, asked := tasted(t, `{"text":"A red shed at dusk."}`)
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			s.Radiance, s.Assistant.Model = radiance.New(upstream.URL, ""), "cloud/talker"
			a.Access.AllModels, a.Access.Features["promptAssistant"] = true, true
			job := jobs.Job{ID: 1, Kind: "image", Model: radiancefake.ImageModel, Origin: "chat", Enhance: style, SetAside: aside}
			if _, err := s.rewrite(t.Context(), a, &job, style, nil, "a red shed", ""); err != nil {
				t.Fatalf("%s %s: %v", style, name, err)
			}
			system := (*asked)[len(*asked)-1][0].Content
			if strings.Contains(system, "film grain") != (aside == nil) || !strings.Contains(system, "hats") {
				t.Errorf("%s, %s: told %s", style, name, system)
			}
		}
	}
}

// A negative prompt lists what to keep out, so its writer is told nothing Taste always includes.
func TestANegativePromptsWriterIsToldOfNoAlwaysWord(t *testing.T) {
	t.Parallel()
	s, a, asked := tasted(t, `{"text":"blur, watermark"}`)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	a.Access.Features["promptAssistant"] = true
	if _, err := s.Assist(t.Context(), a, Input{Action: "negative", Model: "cloud/talker", Prompt: "a red shed"}); err != nil {
		t.Fatal(err)
	}
	if system := (*asked)[0][0].Content; strings.Contains(system, "film grain") || !strings.Contains(system, "hats") {
		t.Errorf("told %s", system)
	}
}

// A model that applies no negative prompt is refused one, rather than answered with words it would never read.
func TestANegativeIsRefusedForAModelThatTakesNone(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{Role: "assistant", Content: `{"text":"blur"}`}, nil
	}
	for model, takes := range map[string]bool{radiancefake.InpaintModel: true, radiancefake.ImageModel: false} {
		_, err := s.Assist(t.Context(), a, Input{Action: "negative", Model: "cloud/talker", GenerationModel: model, Prompt: "a red shed"})
		if (err == nil) != takes || err != nil && !strings.Contains(err.Error(), "takes no negative prompt") {
			t.Errorf("%s: %v", model, err)
		}
	}
}

// A prompt no text model could adapt to its model's guide runs as it was, and its history says so.
func TestAPromptLeftUnadaptedSaysSo(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "guides", ID: "sdxl", Name: "Tags", Data: []byte(`{"instruction":"Write tags."}`)}}); err != nil {
		t.Fatal(err)
	}
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{}, errors.New("no answer")
	}
	const prompt = "a gum tree at dusk"
	job := jobs.Job{ID: 1, Origin: "chat", Kind: "image", Model: radiancefake.ImageModel, Enhance: settings.EnhanceGuides,
		History: provenance.PromptHistory{{Step: provenance.StepChat, Prompt: prompt}}}
	params := map[string]json.RawMessage{"prompt": json.RawMessage(`"` + prompt + `"`)}
	if adapted, err := s.Enhance(t.Context(), a, &job, params); err != nil || adapted {
		t.Fatalf("adapted %t: %v", adapted, err)
	}
	if last := job.History[len(job.History)-1]; last.Step != provenance.StepSkipped || last.Detail != notAdapted || last.Prompt != prompt {
		t.Errorf("its history ends with %+v", last)
	}
}

// Every writer of a prompt's content is told what its model does best and its whole guide; one that only fits
// a finished prompt to its model's form is told the guide alone, as it may add nothing.
func TestWritersAreToldOfTheirModel(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	const guide = "Image rules:\n- Write tags.\n\nVideo rules:\n- Name the camera move."
	instruction, _ := json.Marshal(map[string]string{"instruction": guide})
	if err := records.Import(t.Context(), s.Store, []records.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Tags", Data: instruction},
		{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Description: "Glossy studio portraits", Data: []byte(`{"kind":"image"}`)},
		{Kind: "guides", ID: radiancefake.InpaintModel, Name: "Negatives", Data: instruction},
		{Kind: "models", ID: radiancefake.InpaintModel, Name: "Fixture Inpaint", Description: "Glossy studio portraits", Data: []byte(`{"kind":"image"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		in        Input
		strengths bool
	}{
		"enhance":  {Input{Action: "rewrite"}, true},
		"adapt":    {Input{Action: "rewrite", TemplateID: settings.EnhanceGuides}, false},
		"fix":      {Input{Action: "fix", Issue: "six fingers"}, true},
		"negative": {Input{Action: "negative", GenerationModel: radiancefake.InpaintModel}, true},
	} {
		var asked string
		s.Cloud.Converse = func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			if strings.Contains(messages[0].Content, `"text"`) {
				asked = messages[0].Content
			}
			return radiance.ChatMessage{Role: "assistant", Content: `{"text":"a gum tree at dusk"}`}, nil
		}
		c.in.Model, c.in.GenerationModel, c.in.Prompt = "cloud/talker", cmp.Or(c.in.GenerationModel, radiancefake.ImageModel), "a gum tree"
		if _, err := s.Assist(t.Context(), a, c.in); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if !strings.Contains(asked, guide) || strings.Contains(asked, "Glossy studio portraits") != c.strengths {
			t.Errorf("%s was told:\n%s", name, asked)
		}
	}
}
