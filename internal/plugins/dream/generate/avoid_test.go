package generate

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestNeverReachesEveryDreamWriter(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	dreamtest.NeverHats(t, db, a.ID)
	steering, err := dreamtest.Tasted(db, nil).Taste().Steering(ctx, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	never := steering.Phrases()
	ideas := writer.Writing{Template: "x", Kind: "image", Model: "m", Steering: steering.Lines(), Excluded: never}
	if sent := ideas.Fresh(accounts.Account{}, "").Messages("")[1].Content; !strings.Contains(sent, "Never include these or anything equivalent, not even negated: hats") {
		t.Errorf("the idea writer wasn't told: %s", sent)
	}
	if ideas.Fresh(accounts.Account{}, "").Problem("A sailor in a wide hat.") == "" || ideas.Fresh(accounts.Account{}, "").Problem("A sailor on that chat show.") != "" {
		t.Error("a written idea should be refused for a hat, and only for one")
	}
	if sent := (writer.Writing{Change: "Make it night", Source: "A sailor", Excluded: never}).Applied(accounts.Account{}, "").Messages()[1].Content; !strings.Contains(sent, "hats") {
		t.Errorf("the change writer wasn't told: %s", sent)
	}
	job := jobs.Job{Request: json.RawMessage(`{"prompt":"A sailor","negative_prompt":"blurry"}`)}
	(New(&core.Service{})).steerNegative(ctx, a, &job, never)
	if !strings.Contains(string(job.Request), `"blurry, hats"`) {
		t.Errorf("the negative prompt lacks the avoidance: %s", job.Request)
	}

	services, b, sent := dreamtest.FakeChat(t, "resident", dreamtest.H3Reply)
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c := wire.Card{Kind: "video", Source: "explore", Prompt: "A woman runs.", Inputs: json.RawMessage(`{"model":"h3"}`), Clip: wire.ClipWriting{Excluded: []string{"hats", "music"}}}
	s.writer.WriteClip(ctx, b, &c, map[string]capability.Set{"h3": {Kind: "video", Audio: true}}, 8, "sometimes")
	// H3's own section labels, such as its music line, are not what the clip shows.
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "anything equivalent, not even negated: hats, music") || c.Prompt != dreamtest.H3Prompt {
		t.Errorf("the motion writer wasn't told, or a format label was refused: %d chats, %s", len(*sent), c.Prompt)
	}
}

// A learnt avoidance is a dislike: writers keep off it, but it is no rule, and a project that asks for it has it.
func TestALearntAvoidanceIsADislikeAndNoRule(t *testing.T) {
	t.Parallel()
	db, a := dreamtest.ScreenStore(t)
	dreamtest.AvoidHats(t, db, a.ID)
	steering, err := dreamtest.Tasted(db, nil).Taste().Steering(t.Context(), a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	if never := steering.Phrases(); len(never) != 0 {
		t.Errorf("it was learnt as a rule: %q", never)
	}
	w := writer.Writing{Template: "x", Kind: "image", Model: "m", Steering: steering.Lines(), Excluded: steering.Phrases(), Avoided: writer.SoftDislikes(steering)}
	if sent := w.Fresh(accounts.Account{}, "").Messages("")[1].Content; !strings.Contains(sent, "Less of: hats") || strings.Contains(sent, "Never include") {
		t.Errorf("the idea writer was told: %s", sent)
	}
	if w.Fresh(accounts.Account{}, "").Problem("A sailor in a wide hat.") == "" {
		t.Error("an idea nobody asked for should keep off a dislike")
	}
	w.Project = &wire.Project{Brief: wire.Brief{Description: "Sailors in hats"}}
	if problem := w.Fresh(accounts.Account{}, "").Problem("A sailor in a wide hat."); problem != "" {
		t.Errorf("a project's own subject was refused: %s", problem)
	}
}
