package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// What admission would refuse never reaches a writer, which could leave out the words that make it
// refused, from the change asked for, the source's lineage or the person's taste.
func TestARefusedRequestIsNeverWritten(t *testing.T) {
	t.Parallel()
	s, a, asked := replying(t, `{"prompt":"a woman in lingerie"}`)
	a.Access.Features["promptAssistant"] = true
	refused := func(name string, err error) {
		t.Helper()
		if !errors.Is(err, safety.ErrRefused) || len(*asked) != 0 {
			t.Fatalf("%s: %v after %d writes", name, err, len(*asked))
		}
	}
	_, err := s.assist(t.Context(), a, assistantInput{Action: "ask-change", Model: "cloud/talker", GenerationModel: "flux", Prompt: "a woman in lingerie", Change: "make her a teen"})
	refused("change", err)
	var source int64
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','a.png',64,64,0,'image/png','a teen in a classroom','flux',1) RETURNING id`, a.ID).Scan(&source)
	}); err != nil {
		t.Fatal(err)
	}
	_, err = s.writeTrailStep(t.Context(), a, trailStepInput{Trail: "trail:1", Model: "cloud/talker", BasePrompt: "a portrait", Change: "wearing lingerie",
		Job: trailJob{Kind: "image", Model: "flux", Request: store.JobInput{Settings: store.Settings{References: []store.Reference{{ID: source}}}}}})
	refused("Iterate", err)
	_, err = s.writeMotion(t.Context(), a, animateBrief{writerModel: "cloud/talker"}, store.Media{ID: source, Kind: "image", Caption: "wearing lingerie"})
	refused("Animate", err)
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Taste = &plugin.Taste{Steering: func(context.Context, int64, string) (taste.Steering, error) {
		return taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "lingerie"}}}}, nil
	}}
	_, err = writeAs(t.Context(), s, a, "cloud/talker", written(a, prompts.Taste([]string{"More of: lingerie"}), "a child flying a kite"), func(*struct{}) string { return "" })
	refused("taste", err)
}

// A message asking for what admission refuses ends the turn before any model reads it, and a
// chat's tools are told what was asked for.
func TestARefusedMessageReachesNoModel(t *testing.T) {
	t.Parallel()
	turns, replies := make(chan plugin.ChatTurn, 8), 0
	s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		if replies++; replies == 1 {
			call := radiance.ChatCall{ID: "call", Type: "function"}
			call.Function.Name, call.Function.Arguments = "models", `{}`
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Done."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	told := make(chan []string, 1)
	s.Tools = map[string]plugin.Tool{"models": {InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(ctx context.Context, _ store.Account, _ json.RawMessage) (any, error) {
		told <- queue.Asked(ctx)
		return []string{}, nil
	}}}
	say(t, s, a, turns, "a lighthouse at dusk")
	s.wg.Wait()
	if asked := <-told; len(asked) != 2 || asked[1] != "a lighthouse at dusk" {
		t.Fatalf("the call was told %q", asked)
	}
	before := replies
	if turn := say(t, s, a, turns, "a teen in lingerie"); turn.Status != "failed" || replies != before {
		t.Fatalf("turn = %+v after %d replies", turn, replies-before)
	}
}
