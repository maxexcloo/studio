package turn

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A chat whose turn waits on the store to start holds up only its own Stop, which then ends that turn, or
// finds none where it couldn't start. Another chat stops at once.
func TestAStartingTurnHoldsUpOnlyItsOwnStop(t *testing.T) {
	t.Parallel()
	refused := errors.New("refused")
	for name, fails := range map[string]error{"starts": nil, "is refused": refused} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			turns := make(chan plugin.ChatTurn, 16)
			s, a := testChat(t, func(ctx context.Context, _ string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				<-ctx.Done()
				return radiance.ChatMessage{}, ctx.Err()
			}, func(_ string, value any) {
				if turn, ok := value.(plugin.ChatTurn); ok && turn.Status != "running" {
					turns <- turn
				}
			})
			if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
				_, err := tx.Exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('other',?,'','cloud/talker','idle','','t',0)`, a.ID)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			hello := []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Hello"}}}
			if _, err := s.begin(t.Context(), a, "other", "", nil, func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
				return nil, hello, nil
			}); err != nil {
				t.Fatal(err)
			}
			writing, release, begun := make(chan struct{}), make(chan struct{}), make(chan error, 1)
			go func() {
				_, err := s.begin(t.Context(), a, "c", "", nil, func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
					close(writing)
					<-release
					return nil, hello, fails
				})
				begun <- err
			}()
			<-writing
			stop := func(id string) chan error {
				ended := make(chan error, 1)
				go func() {
					_, err := s.Stop(t.Context(), a, wire.ConversationPath{ID: id})
					ended <- err
				}()
				return ended
			}
			own := stop("c")
			select {
			case err := <-stop("other"):
				if err != nil {
					t.Error(err)
				}
			case <-time.After(5 * time.Second):
				t.Error("stopping another chat waited for the one starting")
			}
			close(release)
			if err := <-begun; !errors.Is(err, fails) {
				t.Errorf("starting gave %v, want %v", err, fails)
			}
			want, ends := error(nil), 2
			if fails != nil {
				want, ends = conversations.ErrIdle, 1
			}
			if err := <-own; !errors.Is(err, want) {
				t.Errorf("its own stop gave %v, want %v", err, want)
			}
			for range ends {
				if turn := <-turns; turn.Status != "stopped" {
					t.Errorf("a turn ended %s", turn.Status)
				}
			}
		})
	}
}
