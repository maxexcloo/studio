package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestTastePromptsEnforcesCloudChatModelPolicy(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	chat := radiance.Model{ID: "cloud/text"}
	chat.Capabilities.Chat = true
	uncensored := radiance.Model{ID: "cloud/text-uncensored"}
	uncensored.Capabilities.Chat = true
	restricted := radiance.Model{ID: "cloud/text-restricted"}
	restricted.Capabilities.Chat = true
	cloud := &plugin.Cloud{
		Models: func(context.Context) ([]radiance.Model, error) {
			return []radiance.Model{chat, uncensored, restricted}, nil
		},
		Chat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			return tastetest.Answered(messages), nil
		},
	}
	s, account := tasteStore(t, func(deps *plugin.Services) { deps.Radiance, deps.Cloud = radiance.New(upstream.URL, ""), cloud })
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO restricted_models(model) VALUES ('cloud/text-restricted')")
		return err
	})
	post := func(model string, features map[string]bool) int {
		r := httptest.NewRequest(http.MethodPost, "/prompts", strings.NewReader(`{"model":"`+model+`"}`))
		w := httptest.NewRecorder()
		a := account
		a.Access = accounts.Access{Features: features}
		plugin.Handle(s.promptideas.Write).Serve(w, r, a)
		return w.Code
	}
	base := map[string]bool{"promptAssistant": true, "cloudModels": true}
	if code := post("cloud/text-uncensored", base); code != 400 {
		t.Fatalf("uncensored cloud model without access returned %d, want 400", code)
	}
	if code := post("cloud/text-restricted", base); code != 400 {
		t.Fatalf("restricted cloud model without access returned %d, want 400", code)
	}
	if code := post("cloud/not-offered", base); code != 400 {
		t.Fatalf("unlisted cloud model returned %d, want 400", code)
	}
	withUncensored := map[string]bool{"promptAssistant": true, "cloudModels": true, "uncensoredModels": true}
	if code := post("cloud/text-restricted", withUncensored); code != 200 {
		t.Fatalf("restricted cloud model with access returned %d, want 200", code)
	}
}

func TestTastePromptsKeepToNever(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	chat := radiance.Model{ID: "cloud/text"}
	chat.Capabilities.Chat = true
	var mu sync.Mutex
	var calls [][]radiance.ChatMessage
	cloud := &plugin.Cloud{
		Models: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{chat}, nil },
		Chat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			mu.Lock()
			defer mu.Unlock()
			calls = append(calls, messages)
			switch len(calls) {
			case 1:
				return ideastest.Ideas("a clown on a neon street at dusk"), nil
			case 3:
				return `{"label":"Potter","brief":"Rain","prompt":"A potter0 and a clown shape a bowl0 in a barn0"}`, nil
			}
			return tastetest.Answered(messages[:2]), nil
		},
	}
	s, account := tasteStore(t, func(deps *plugin.Services) { deps.Radiance, deps.Cloud = radiance.New(upstream.URL, ""), cloud })
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a clown in a rain-soaked night market','m',0,'composer','star')`, account.ID); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO taste_profiles VALUES (?,'{"likes":{"text":"","refs":[]},"dislikes":{"text":"","refs":[{"kind":"words","id":"clown","never":true}]},"areas":["suggestions"]}')`, account.ID)
		return err
	})
	r := httptest.NewRequest(http.MethodPost, "/prompts", strings.NewReader(`{"model":"cloud/text"}`))
	w := httptest.NewRecorder()
	a := account
	a.Access = accounts.Access{Features: map[string]bool{"promptAssistant": true, "cloudModels": true}}
	plugin.Handle(s.promptideas.Write).Serve(w, r, a)
	// One of the prompts is written twice.
	if w.Code != 200 || len(calls) != 7 || strings.Contains(w.Body.String(), "clown") {
		t.Fatalf("status=%d calls=%d body=%s", w.Code, len(calls), w.Body)
	}
	if last := calls[1][len(calls[1])-1].Content; !strings.Contains(last, `"clown"`) {
		t.Errorf("another try should name the violated Never phrase: %s", last)
	}
}

// The writer of prompt ideas is told of the LoRAs the draft runs with, whether or not it names a model.
func TestPromptIdeasAreWrittenForTheDraftsLoRAs(t *testing.T) {
	t.Parallel()
	for name, body := range map[string]string{
		"with a model":    `{"model":"cloud/text","generationModel":"` + radiancefake.ImageModel + `","loras":["netting"]}`,
		"without a model": `{"model":"cloud/text","loras":["netting"]}`,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			var mu sync.Mutex
			told, asked := 0, 0
			cloud := &plugin.Cloud{Chat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
				mu.Lock()
				defer mu.Unlock()
				asked++
				for _, m := range messages {
					if strings.Contains(m.Content, "Knotted rope textures") && strings.Contains(m.Content, "kn0t") {
						told++
						break
					}
				}
				return tastetest.Answered(messages), nil
			}}
			s, a := tasteStore(t, func(deps *plugin.Services) { deps.Radiance, deps.Cloud = radiance.New(upstream.URL, ""), cloud })
			tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
				_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,version,uncensored)
					VALUES (0,'loras','netting','Netting','Knotted rope textures','{"triggers":["kn0t"]}',1,0)`)
				return err
			})
			a.Access = accounts.Access{AllModels: true, Features: map[string]bool{"promptAssistant": true, "cloudModels": true}}
			w := httptest.NewRecorder()
			plugin.Handle(s.promptideas.Write).Serve(w, httptest.NewRequest(http.MethodPost, "/prompts", strings.NewReader(body)), a)
			if w.Code != 200 || asked == 0 || told != asked {
				t.Errorf("status %d, %d of %d requests told of the LoRA: %s", w.Code, told, asked, w.Body)
			}
		})
	}
}

// Prompt ideas leave a Radiance model that has to load to the cloud, unasked, and turn to Radiance
// only without a cloud or once it is out, found out before or during the call.
func TestPromptIdeasLeaveAColdModelUnasked(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		model string
		out   bool
		cloud int32
		asked bool
	}{
		"cloud":    {"cloud/text", false, 5, false},
		"no cloud": {"", false, 0, true},
		"out":      {"cloud/text", true, 1, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			cold, asked := radiancefake.Counted(radiancefake.Cold(50*time.Millisecond, 10*time.Millisecond))
			upstream := httptest.NewServer(cold)
			t.Cleanup(upstream.Close)
			var clouds atomic.Int32
			assistant := &choosing.Assistant{Model: c.model, CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
				clouds.Add(1)
				if c.out {
					return "", &radiance.HTTPError{Status: 503}
				}
				return tastetest.Answered(messages), nil
			}}
			s, a := tasteStore(t, func(deps *plugin.Services) {
				deps.Radiance, deps.Assistant = radiance.New(upstream.URL, ""), assistant
			})
			a.Access = accounts.Access{AllModels: true, Features: map[string]bool{"promptAssistant": true, "cloudModels": true}}
			w := httptest.NewRecorder()
			plugin.Handle(s.promptideas.Write).Serve(w, httptest.NewRequest(http.MethodPost, "/prompts", strings.NewReader(`{"model":"`+radiancefake.ChatModel+`"}`)), a)
			var made struct{ Ideas []json.RawMessage }
			if err := json.Unmarshal(w.Body.Bytes(), &made); err != nil || w.Code != 200 || len(made.Ideas) != 4 {
				t.Errorf("answered %d with %s, %v", w.Code, w.Body, err)
			}
			if clouds.Load() != c.cloud || (asked.Load() > 0) != c.asked {
				t.Errorf("the cloud was asked %d times and Radiance %d", clouds.Load(), asked.Load())
			}
		})
	}
}
