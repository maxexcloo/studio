package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestAnimateEnforcesNeverAndCarriesWritingTasteNotes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a, asked := replying(t, `{"prompt":"A sailor in a wide hat walks down a sunlit pier."}`,
		`{"prompt":"A sailor walks down a sunlit pier as waves roll in."}`)
	a.Role = accounts.Administrator
	a.Access.AllModels = true
	a.Access.Features["promptAssistant"] = true
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "fixture")
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: s.Store, Radiance: s.Radiance, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	s.Enabled, s.Core = func(id string) bool { return id == "taste" }, domains.New(tastes.Offers)
	var mediaID int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO taste_profiles VALUES (?,json_object(
			'likes',json_object('text','','refs',json('[{"kind":"words","id":"cinematic","always":true}]')),
			'dislikes',json_object('text','','refs',json('[{"kind":"words","id":"hats","never":true},{"kind":"words","id":"music","never":true}]')),
			'areas',json('["writing"]')))`, a.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,'Prefer steady handheld motion',0)`, a.ID); err != nil {
			return err
		}
		return tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',512,512,0,'image/png','a sailor by the sea','m',0) RETURNING id`, a.ID).Scan(&mediaID)
	}); err != nil {
		t.Fatal(err)
	}

	// A prompt a chat writes with a Never word is refused; one the person typed runs.
	hatted := AnimateInput{IDs: []int64{mediaID}, GenerationModel: radiancefake.VideoModel, Prompt: "A sailor in a wide hat walks down a pier."}
	chat := jobrequest.WithOrigin(ctx, provenance.Origin{Kind: "chat"}, "")
	if _, err := s.Animate(chat, a, hatted, false); plugin.Rule(err) != "taste" || !strings.Contains(err.Error(), `"hats"`) {
		t.Fatalf("a chat's prompt with a Never word should be refused: %v", err)
	}
	for name, ctx := range map[string]context.Context{"typed": ctx, "run from its card": generation.WithTyped(chat)} {
		if res, err := s.Animate(ctx, a, hatted, false); err != nil || len(res.Prompts) != 1 || res.Prompts[0].Prompt != hatted.Prompt {
			t.Fatalf("a prompt %s should run as it is: %+v %v", name, res, err)
		}
	}

	// An H3 manual prompt that omits Always and has non_diegetic_music: N/A is allowed.
	h3Clean := "integrated_multimodal_description: [Shot 1] The sailor shown in <Picture 1> steps forward.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	if res, err := s.Animate(ctx, a, AnimateInput{
		IDs:             []int64{mediaID},
		GenerationModel: radiancefake.VideoModel,
		Prompt:          h3Clean,
	}, false); err != nil || len(res.Prompts) != 1 || res.Prompts[0].Prompt != h3Clean {
		t.Fatalf("clean H3 manual prompt should be accepted: res=%+v err=%v", res, err)
	}

	// The motion writer receives writing Taste notes and retries automatically when a reply hits Never.
	res, err := s.Animate(ctx, a, AnimateInput{
		IDs:             []int64{mediaID},
		Model:           "cloud/talker",
		GenerationModel: radiancefake.VideoModel,
		Seconds:         5,
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	// The first call names what the clip could show.
	calls := *asked
	if len(calls) != 3 || !strings.Contains(calls[0][1].Content, "Their note: Prefer steady handheld motion") || !strings.Contains(calls[1][0].Content, "Their note: Prefer steady handheld motion") ||
		!strings.Contains(calls[2][len(calls[2])-1].Content, `"hats"`) || res.Prompts[0].Error != "" ||
		res.Prompts[0].Prompt != "A sailor walks down a sunlit pier as waves roll in." {
		t.Fatalf("Animate writer should pass notes and rewrite on Never: asked=%d res=%+v", len(calls), res)
	}

	// Any writer with something left to choose is told of their notes, and one that carries out a direct edit isn't.
	const note = "Their note: Prefer steady handheld motion"
	if told, _, err := s.Writing(ctx, a.ID, "writing"); err != nil || !strings.Contains(told, note) {
		t.Errorf("a prompt's writer was told %q, %v", told, err)
	}
	if told, _, err := s.changing(ctx, a.ID); err != nil || strings.Contains(told, note) {
		t.Errorf("a direct edit's writer was told %q, %v", told, err)
	}

	// A long clip's part that names a Never word is written again.
	replies := []string{"The sailor lifts wide hats from a crate", "The sailor lifts a coil of rope from a crate"}
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		reply := replies[0]
		replies = replies[1:]
		return radiance.ChatMessage{Role: "assistant", Content: `{"prompt":"` + reply + `"}`}, nil
	}
	params := map[string]json.RawMessage{"prompt": json.RawMessage(`"a sailor unpacks a crate"`)}
	jobrequest.SetClipParts(params, []jobrequest.ClipPart{{Seconds: 8}})
	if err := s.expand(ctx, a, &jobs.Job{Kind: "video", Model: radiancefake.VideoModel}, params); err != nil {
		t.Fatal(err)
	}
	if parts := jobrequest.ClipParts(params); len(parts) != 1 || parts[0].Prompt != "The sailor lifts a coil of rope from a crate" {
		t.Errorf("the part was written as %+v", parts)
	}
}

// A clip the person directs is written at once, unless its writer finds that they said nothing of what
// happens: that is then chosen as any other clip's is, and the clip written from it.
func TestAnInstructionThatLeavesWhatHappensOpenGetsAnIdea(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		instruction string
		replies     []string
		calls       int
		steps       []provenance.PromptStepKind
	}{
		"told": {"He throws the net.", []string{`{"prompt":"The sailor throws the net.","open":false}`}, 1, []provenance.PromptStepKind{provenance.StepWritten}},
		"left open": {"Slow push in.", []string{`{"prompt":"The camera pushes in.","open":true}`, `{"prompt":"The camera pushes in as the net tears."}`}, 3,
			[]provenance.PromptStepKind{provenance.StepIdea, provenance.StepWritten}},
	} {
		s, a, item, asked := openStudio(t, c.replies...)
		res, err := s.Animate(t.Context(), a, AnimateInput{IDs: []int64{item.ID}, Model: "cloud/talker", GenerationModel: radiancefake.VideoModel, Instruction: c.instruction, Seconds: 5}, false)
		if err != nil || res.Prompts[0].Error != "" {
			t.Fatalf("%s: %+v %v", name, res, err)
		}
		var steps []provenance.PromptStepKind
		for _, step := range res.Prompts[0].Steps {
			steps = append(steps, step.Step)
		}
		last := (*asked)[len(*asked)-1][0].Content
		if len(*asked) != c.calls || !slices.Equal(steps, c.steps) || !strings.Contains(c.replies[len(c.replies)-1], res.Prompts[0].Prompt) || !strings.Contains(last, c.instruction) {
			t.Errorf("%s: %d calls, steps %v, wrote %q from:\n%s", name, len(*asked), steps, res.Prompts[0].Prompt, last)
		}
	}
}
