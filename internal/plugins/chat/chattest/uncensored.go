package chattest

import (
	"context"
	"database/sql"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Uncensored is what Chat's parts share where the cloud lists a writer and its uncensored version, with the
// account's access as given and, with on, the account preferring uncensored versions. asked lists each model asked to write.
func Uncensored(t *testing.T, access, on bool, fail func(model string) error) (*assistant.Service, accounts.Account, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	answer := func(model string) (string, error) {
		mu.Lock()
		asked = append(asked, model)
		mu.Unlock()
		if fail != nil {
			if err := fail(model); err != nil {
				return "", err
			}
		}
		return `{"text":"A quiet harbour at dawn","title":"Harbour Dawn","motion":[],"steps":[{"label":"Warm Dusk","brief":"Low sun","request":"Relight it at dusk."}]}`, nil
	}
	s, a := New(t, func(_ context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		text, err := answer(model)
		return radiance.ChatMessage{Role: "assistant", Content: text}, err
	}, func(string, any) {})
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	listModels := func(context.Context) ([]radiance.Model, error) {
		var out []radiance.Model
		for _, id := range []string{"cloud/other-uncensored", "cloud/talker", "cloud/writer", "cloud/writer-uncensored"} {
			m := radiance.Model{ID: id}
			m.Capabilities.Chat = true
			out = append(out, m)
		}
		return out, nil
	}
	s.Cloud.Models = listModels
	s.Assistant = &choosing.Assistant{Model: "cloud/writer", CloudModels: listModels,
		CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) { return answer(model) }}
	a.Access.AllModels = true
	a.Access.Features = map[string]bool{"cloudModels": true, "promptAssistant": true, "uncensoredModels": access}
	s.Store.Models.SetRoles(models.Roles{Text: "cloud/writer"})
	Versioned(t, s.Store, "cloud/writer-uncensored")
	if on {
		if _, err := s.Store.Settings.PatchPreferences(t.Context(), a.ID, settings.Preferences{WorkOverrides: settings.WorkOverrides{PreferUncensored: &on}}); err != nil {
			t.Fatal(err)
		}
	}
	return s, a, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
}

// Versioned has Library name version as cloud/writer's uncensored one.
func Versioned(t *testing.T, db *store.Store, version string) {
	t.Helper()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'models','cloud/writer','Writer','',json_object('kind','chat','uncensoredVersion',?1),0,1)
			ON CONFLICT DO UPDATE SET data=excluded.data`, version)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
