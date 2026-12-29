package assistant

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// Improve steers the details it adds from what recent work overuses and says where it couldn't; Tidy,
// which adds none, doesn't ask.
func TestImproveIsSteeredFromWhatRecentWorkOveruses(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		style  string
		out    bool
		steers bool
		lost   string
	}{
		"creative":  {"improve:creative", false, true, ""},
		"no digest": {"improve:creative", true, false, "Recent work couldn't be summed up"},
		"tidy":      {tidyStyle, false, false, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var system string
			s, a := testService(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				if strings.Contains(messages[0].Content, `{"overused": `) {
					if c.out {
						return radiance.ChatMessage{}, errors.New("out")
					}
					return radiance.ChatMessage{Role: "assistant", Content: `{"overused":["rain on glass"]}`}, nil
				}
				system = messages[0].Content
				return radiance.ChatMessage{Role: "assistant", Content: `{"text":"a sailor coils rope"}`}, nil
			})
			a.Access.Features["promptAssistant"] = true
			offerLoRA(t, s)
			if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
				for i := range 8 {
					if _, err := tx.Exec(`INSERT INTO jobs(account_id,kind,provider,model,prompt,request,status,created_at,updated_at) VALUES (?,'image','radiance','m',?,'{}','done',0,0)`, a.ID, fmt.Sprint("a window in rain ", i)); err != nil {
						return err
					}
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			draft, err := s.Assist(t.Context(), a, Input{Action: "rewrite", Model: "cloud/talker", Prompt: "a sailor", TemplateID: c.style})
			if err != nil || strings.Contains(system, "rain on glass") != c.steers || !strings.Contains(draft.Guide, c.lost) || c.lost == "" && draft.Guide != "" {
				t.Errorf("%+v, %v, asked %s", draft, err, system)
			}
		})
	}
}
