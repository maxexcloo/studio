package choosing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Writing that names no model asks one after another, those that see its pictures first, and each is given
// the pictures only where it reads them.
func TestWritingGoesDownOneOrder(t *testing.T) {
	t.Parallel()
	const good, bad = `{"text":"a pier"}`, `{"text":""}`
	pictures := Request{Seeing: []radiance.ChatMessage{{Role: "user", Content: "Write", Images: []string{"data:image/png;base64,AA=="}}}}
	words := Request{Blind: []radiance.ChatMessage{{Role: "user", Content: "Write"}}}
	pictures.Blind = words.Blind
	menu, preload := pictures, pictures
	menu.CloudFirst, preload.CloudOnly = true, true
	for name, c := range map[string]struct {
		request Request
		// says is what each model replies, "refuse" a refusal; one not here is out, or not on Radiance.
		says map[string]string
		want []string
		err  error
	}{
		"the cloud sees":                      {pictures, map[string]string{"cloud/eyes": good, "eyes": good}, []string{"cloud/eyes seeing"}, nil},
		"only Radiance sees":                  {pictures, map[string]string{"cloud/text": good, "eyes": good}, []string{"eyes seeing"}, nil},
		"the cloud sees but writes nothing":   {pictures, map[string]string{"cloud/eyes": bad, "eyes": good}, []string{"cloud/eyes seeing", "cloud/eyes seeing", "eyes seeing"}, nil},
		"Radiance sees but writes nothing":    {pictures, map[string]string{"cloud/text": good, "eyes": bad}, []string{"eyes seeing", "eyes seeing", "cloud/text"}, nil},
		"none sees":                           {pictures, map[string]string{"cloud/text": good, "text": good}, []string{"cloud/text"}, nil},
		"none sees and the cloud is out":      {pictures, map[string]string{"text": good}, []string{"text"}, nil},
		"a refusal is final":                  {pictures, map[string]string{"cloud/eyes": "refuse", "eyes": good}, []string{"cloud/eyes seeing"}, radiance.ErrRefused},
		"words alone":                         {words, map[string]string{"cloud/text": good, "eyes": good}, []string{"cloud/text"}, nil},
		"words the cloud can't write":         {words, map[string]string{"cloud/text": bad, "text": good}, []string{"cloud/text", "cloud/text", "text"}, nil},
		"words nobody can write":              {words, map[string]string{"cloud/text": bad}, []string{"cloud/text", "cloud/text"}, asking.ErrUnusable},
		"no model at all":                     {words, nil, nil, ErrUnavailable},
		"a menu waits on Radiance last":       {menu, map[string]string{"cloud/text": good, "eyes": good}, []string{"cloud/text"}, nil},
		"a menu's Radiance model still sees":  {menu, map[string]string{"eyes": good}, []string{"eyes seeing"}, nil},
		"a preload never comes to Radiance's": {preload, map[string]string{"eyes": good}, nil, ErrCloudOut},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var asked []string
			answer := func(model string, seeing bool) (string, bool) {
				if seeing {
					asked = append(asked, model+" seeing")
				} else {
					asked = append(asked, model)
				}
				return c.says[model], c.says[model] == "refuse"
			}
			card := func(id string) radiance.Model {
				return radiance.Model{ID: id, State: "resident", Capabilities: radiance.Capabilities{Chat: true, ImageInput: strings.HasSuffix(id, "eyes")}}
			}
			cloud, local := []radiance.Model{}, []radiance.Model{}
			for id := range c.says {
				if strings.HasPrefix(id, "cloud/") {
					cloud = append(cloud, card(id))
				} else {
					local = append(local, card(id))
				}
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/chat/completions" {
					_ = json.NewEncoder(w).Encode(map[string]any{"data": local, "models": []any{}})
					return
				}
				var body struct {
					Model    string
					Messages json.RawMessage
				}
				_ = json.NewDecoder(r.Body).Decode(&body)
				reply, _ := answer(body.Model, strings.Contains(string(body.Messages), "image_url"))
				said, _ := json.Marshal(reply)
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", said)
			}))
			t.Cleanup(upstream.Close)
			db := callStore(t)
			client := radiance.New(upstream.URL, "")
			usual := "cloud/text"
			if c.says["cloud/eyes"] != "" {
				usual = "cloud/eyes"
			}
			assistant := &Assistant{Model: usual, CloudModels: func(context.Context) ([]radiance.Model, error) { return cloud, nil },
				CloudChat: func(_ context.Context, model string, messages []radiance.ChatMessage) (string, error) {
					if c.says[model] == "" {
						return "", &remote.Error{Status: 503}
					}
					reply, refused := answer(model, len(messages[0].Images) > 0)
					if refused {
						return "", radiance.ErrRefused
					}
					return reply, nil
				}}
			w := Writers{Assistant: assistant, Radiance: client, Settings: db.Settings, Models: db.Models}
			got, _, err := InOrder(t.Context(), w, accounts.Account{Access: accounts.Access{AllModels: true, Features: map[string]bool{"cloudModels": true}}}, c.request,
				func(r *struct{ Text string }) string {
					if r.Text == "" {
						return "Your reply had no text."
					}
					return ""
				})
			if !errors.Is(err, c.err) || c.err == nil && got.Text != "a pier" {
				t.Errorf("wrote %+v, %v; want error %v", got, err, c.err)
			}
			if !slices.Equal(asked, c.want) {
				t.Errorf("asked %v, want %v", asked, c.want)
			}
		})
	}
}
