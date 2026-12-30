package runner

import (
	"context"
	"database/sql"
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// A run its call left unnamed queues before it is named, already under the person's words, which a
// restart would leave it with; the name that follows leaves one the person has given since.
func TestARunIsNamedAfterItQueues(t *testing.T) {
	t.Parallel()
	for name, renamed := range map[string]string{"named": "", "renamed by the person": "Mine"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			queued, name := make(chan struct{}), make(chan struct{})
			shared, a := chattest.New(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				<-queued
				<-name
				return radiance.ChatMessage{Role: "assistant", Content: `{"title":"Harbour Fog","notes":"Fog over boats."}`}, nil
			}, func(string, any) {})
			talk := conversations.New(shared, files.New(shared))
			s := New(shared, talk, calls.New(shared, talk), writer.New(shared, talk))
			tool := plugin.Tool{Call: func(ctx context.Context, a accounts.Account, _ json.RawMessage) (any, error) {
				defer close(queued)
				jobs, err := s.Store.Jobs.CreateJobBatch(ctx, []jobs.Job{{AccountID: a.ID, Kind: "image", Model: "m", Request: []byte(`{"prompt":"fog"}`),
					Origin: "chat", Run: jobrequest.Run(ctx), SetTitle: jobrequest.RunTitle(ctx)}}, nil, nil)
				if err != nil {
					return nil, err
				}
				return map[string]any{"jobs": []map[string]any{{"id": jobs[0].ID}}}, nil
			}}
			c := wire.Conversation{ID: "c", Model: "cloud/talker", Turn: "t"}
			if _, err := s.runTool(t.Context(), a, c, "make a foggy harbour", "generate", tool, json.RawMessage(`{"prompts":["fog"]}`)); err != nil {
				t.Fatal(err)
			}
			titled := func() (title, notes string) {
				if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
					return tx.QueryRowContext(t.Context(), "SELECT title, notes FROM sets").Scan(&title, &notes)
				}); err != nil {
					t.Fatal(err)
				}
				return title, notes
			}
			if title, _ := titled(); title != "make a foggy harbour" {
				t.Fatalf("a run waiting for its name is called %q", title)
			}
			want := "Harbour Fog"
			if renamed != "" {
				want = renamed
				if err := s.Store.Items.UpdateSet(t.Context(), a.ID, 1, &renamed, nil, nil); err != nil {
					t.Fatal(err)
				}
			}
			close(name)
			s.Wait()
			if title, notes := titled(); title != want || notes != "Fog over boats." {
				t.Fatalf("the run is called %q (%q), want %q", title, notes, want)
			}
		})
	}
}
