package assistant

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// partsService is a service on a fake Radiance, whose account may use the prompt assistant.
func partsService(t *testing.T) (*Service, accounts.Account) {
	t.Helper()
	s, a := testService(t, nil)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	a.Access.AllModels = true
	a.Access.Features["promptAssistant"] = true
	return s, a
}

// Each part of a long clip is written in turn, knowing the whole clip and the part before it.
func TestLongClipPartsAreWrittenInTurn(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	var asked []string
	replies := []string{"A red boat pulls away from the jetty", "Spray flies as the hull climbs a wave", "Ropes land on the far quay"}
	s.Cloud.Converse = func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages[0].Content+messages[1].Content)
		return radiance.ChatMessage{Role: "assistant", Content: `{"prompt":"` + replies[len(asked)-1] + `"}`}, nil
	}
	job := jobs.Job{Kind: "video", Model: radiancefake.VideoModel}
	params := map[string]json.RawMessage{"prompt": json.RawMessage(`"a boat leaves, crosses and lands"`)}
	jobrequest.SetClipParts(params, []jobrequest.ClipPart{{Seconds: 8}, {Seconds: 8}, {Seconds: 7}})
	if err := s.expand(t.Context(), a, &job, params); err != nil {
		t.Fatal(err)
	}
	parts := jobrequest.ClipParts(params)
	if len(asked) != 3 || len(parts) != 3 {
		t.Fatalf("asked %d times for %d parts", len(asked), len(parts))
	}
	for i, part := range parts {
		if part.Prompt != replies[i] || !strings.Contains(asked[i], "a boat leaves, crosses and lands") || i > 0 && !strings.Contains(asked[i], replies[i-1]) {
			t.Errorf("part %d is %q, asked with %q", i+1, part.Prompt, asked[i])
		}
	}
}

// A clip a retry or fallback moved to another family of models is written again in that family's
// form, and keeps its prompt on its own.
func TestAMovedClipIsWrittenAgainForItsNewFamily(t *testing.T) {
	t.Parallel()
	const h3 = "integrated_multimodal_description: [Shot 1] A gull lands.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	for name, c := range map[string]struct {
		job           jobs.Job
		prompt, reply string
		want          string
		asked         bool
	}{
		"from H3":            {jobs.Job{Action: "animate", Fallback: "Switched from Fixture Video Frames after a failure"}, h3, "A gull lands as waves hiss.", "A gull lands as waves hiss.", true},
		"from the cloud":     {jobs.Job{Action: "animate", Fallback: "Switched from Grok Imagine Video 1.5 after a refusal"}, "A gull lands.", "The gull lands.", "The gull lands.", true},
		"Dream's":            {jobs.Job{Origin: "dream", Fallback: "Switched from Grok Imagine Video 1.5 at the cloud limit"}, "A gull lands.", "The gull lands.", "The gull lands.", true},
		"unwritten":          {jobs.Job{Action: "animate", Fallback: "Switched from Fixture Video Frames after a failure"}, h3, h3, "A gull lands. Waves.", true},
		"same model":         {jobs.Job{Action: "animate"}, "A gull lands.", "", "A gull lands.", false},
		"new default":        {jobs.Job{Action: "animate", Fallback: "Switched to Fixture Video"}, "A gull lands.", "", "A gull lands.", false},
		"H3's from Chat":     {jobs.Job{Origin: "chat"}, h3, "A gull lands as waves hiss.", "A gull lands as waves hiss.", true},
		"H3's, unwritten":    {jobs.Job{Origin: "chat"}, h3, h3, "A gull lands. Waves.", true},
		"H3's, adapted":      {jobs.Job{Origin: "mcp", Enhance: settings.EnhanceGuides}, h3, "A gull lands as waves hiss.", "A gull lands as waves hiss.", true},
		"a prompt as it was": {jobs.Job{Fallback: "Switched from Grok Imagine Video 1.5 after a refusal"}, "A gull lands.", "", "A gull lands.", false},
	} {
		s, a := partsService(t)
		asked := 0
		s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
			asked++
			reply, _ := json.Marshal(map[string]string{"prompt": c.reply})
			return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
		}
		prompt, _ := json.Marshal(c.prompt)
		params := map[string]json.RawMessage{"prompt": prompt}
		c.job.Kind, c.job.Model = "video", radiancefake.VideoModel
		if err := s.expand(t.Context(), a, &c.job, params); err != nil {
			t.Fatal(err)
		}
		var got string
		_ = json.Unmarshal(params["prompt"], &got)
		if got != c.want || asked > 0 != c.asked {
			t.Errorf("%s: sent %q after %d asks, want %q", name, got, asked, c.want)
		}
	}
}

// A picture made from a clip's prompt is drawn from what the clip shows, with none of its labels, and
// a clip stays in sections where its model reads them.
func TestOnlyAModelThatReadsSectionsIsSentThem(t *testing.T) {
	t.Parallel()
	const h3 = "integrated_multimodal_description: [Shot 1] The gull of <Picture 1> lands.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	s, a := partsService(t)
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		t.Error("asked a text model")
		return radiance.ChatMessage{}, nil
	}
	if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "guides", ID: radiancefake.VideoModel, Name: "Sections", Data: []byte(`{"format":"sections"}`)}}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ kind, model, want string }{
		{"image", radiancefake.ImageModel, "The gull of lands."},
		{"video", radiancefake.VideoModel, h3},
	} {
		prompt, _ := json.Marshal(h3)
		params := map[string]json.RawMessage{"prompt": prompt}
		if err := s.expand(t.Context(), a, &jobs.Job{Kind: c.kind, Model: c.model, Origin: "chat"}, params); err != nil {
			t.Fatal(err)
		}
		var got string
		if _ = json.Unmarshal(params["prompt"], &got); got != c.want {
			t.Errorf("a %s model was sent %q, want %q", c.kind, got, c.want)
		}
	}
}

// A clip's rewrite that lost its model's form is asked for once more, and used if it is still without it.
func TestARewriteIsAskedAgainForItsModelsForm(t *testing.T) {
	t.Parallel()
	const h3 = "integrated_multimodal_description: [Shot 1] A gull lands."
	s, a := partsService(t)
	if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "guides", ID: radiancefake.VideoModel, Name: "Sections", Data: []byte(`{"format":"sections","instruction":"Write sections."}`)}}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		replies []string
		want    string
	}{{[]string{"A gull lands.", h3}, h3}, {[]string{"A gull lands.", "The gull lands."}, "The gull lands."}, {[]string{h3}, h3}} {
		asked := 0
		s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
			reply, _ := json.Marshal(map[string]string{"text": c.replies[min(asked, len(c.replies)-1)]})
			asked++
			return radiance.ChatMessage{Role: "assistant", Content: string(reply)}, nil
		}
		draft, err := s.Assist(t.Context(), a, Input{Action: "rewrite", Model: "cloud/talker", TemplateID: settings.EnhanceGuides, Prompt: "a gull", GenerationModel: radiancefake.VideoModel})
		if err != nil || draft.Text != c.want || asked != len(c.replies) {
			t.Errorf("%q gave %q after %d asks: %v", c.replies, draft.Text, asked, err)
		}
	}
}
