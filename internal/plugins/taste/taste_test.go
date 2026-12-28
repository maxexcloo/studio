package taste_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	plugintaste "github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestTasteLearnsFromVerdictsAndResets(t *testing.T) {
	t.Parallel()
	var embeddingCalls atomic.Int64
	started, release := make(chan struct{}), make(chan struct{})
	var unblock sync.Once
	defer unblock.Do(func() { close(release) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/admin/fleet":
			io.WriteString(w, `{"models":[{"id":"fixture-embed","state":"resident"},{"id":"fixture-chat","state":"resident"}]}`)
		case "/v1/embeddings":
			if embeddingCalls.Add(1) == 1 {
				close(started)
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
			}
			var input struct {
				Model string
				Input []string
			}
			if json.NewDecoder(r.Body).Decode(&input) != nil || input.Model != "fixture-embed" {
				http.Error(w, "invalid embedding request", 400)
				return
			}
			data := []map[string]any{}
			for i, text := range slices.Backward(input.Input) {

				vector := [3]int{0, 0, 1}
				switch {
				case strings.Contains(text, "forest") && strings.Contains(text, "soft light"):
					vector = [3]int{1, 0, 0}
				case strings.Contains(text, "city"):
					vector = [3]int{0, 1, 0}
				}
				data = append(data, map[string]any{"index": i, "embedding": vector})
			}
			json.NewEncoder(w).Encode(map[string]any{"data": data})
		case "/v1/chat/completions":
			var body struct {
				Model    string
				Messages []struct{ Content json.RawMessage }
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				http.Error(w, "invalid chat request", 400)
				return
			}
			switch body.Model {
			case "fixture-chat":
				if len(body.Messages) != 2 || !strings.Contains(string(body.Messages[1].Content), "forest") {
					http.Error(w, "proposal request missing taste examples", 400)
					return
				}
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"ideas\\\":[{\\\"label\\\":\\\"Misty Fern\\\",\\\"brief\\\":\\\"Soft morning light\\\",\\\"prompt\\\":\\\"Fern in the forest\\\"}]}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			default:
				http.NotFound(w, r)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer func() { unblock.Do(func() { close(release) }); upstream.Close() }()

	base := "/api/plugins/taste"
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"taste": taste.Plugin{}}, map[string]config.Plugin{
		"taste": {Enabled: true},
	})
	put := func(account int64, prompt string) store.Media {
		t.Helper()
		item, err := f.Files.Ingest(t.Context(), "taste:"+prompt, media.Input{
			Record: store.Media{AccountID: account, Kind: "image", MIME: "image/png", Prompt: prompt, Model: "fixture-image", SetID: apitest.NamedSet(t, f, account, "fixture-set")},
			Body:   io.NopCloser(strings.NewReader(prompt)),
		})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	forest, city := put(1, "misty forest"), put(1, "city skyline")
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		// The gallery describer's caption is what Taste embeds beside the prompt.
		_, err := tx.Exec("UPDATE media SET caption='soft light' WHERE id=?", forest.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	type explanation struct {
		Samples         int
		Liked, Disliked []struct{ Name string }
	}
	explain := func() explanation {
		return apitest.ReadJSON[struct{ Learnt explanation }](t, apitest.Request(t, f, "GET", base+"/profile", "", nil, 200)).Learnt
	}
	if e := explain(); e.Samples != 0 {
		t.Fatalf("Taste learnt before any rating: %+v", e)
	}

	verdict := fmt.Sprintf("/api/media/%d/verdict", forest.ID)
	apitest.Request(t, f, "PUT", verdict, `{"verdict":"star"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", city.ID), `{"verdict":"hide"}`, nil, 200).Body.Close()
	if e := explain(); e.Samples != 2 {
		t.Fatalf("wrong training sample count: %+v", e)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("background embedding did not start")
	}
	unblock.Do(func() { close(release) })
	suggestion := apitest.ReadJSON[struct {
		Ideas []struct{ Label, Brief, Prompt string }
	}](t, apitest.Request(t, f, "POST", base+"/prompts", `{"model":"fixture-chat"}`, nil, 200))
	if len(suggestion.Ideas) != 1 || suggestion.Ideas[0].Label != "Misty Fern" || !strings.Contains(suggestion.Ideas[0].Prompt, "forest") {
		t.Fatalf("unrelated proposal: %+v", suggestion)
	}

	apitest.Request(t, f, "DELETE", base+"/profile", "", nil, 204).Body.Close()
	if e := explain(); e.Samples != 0 {
		t.Fatalf("reset retained training: %+v", e)
	}

	apitest.Request(t, f, "PUT", verdict, `{"verdict":"hide"}`, nil, 200).Body.Close()
	if e := explain(); e.Samples != 1 || len(e.Liked) != 0 {
		t.Fatalf("new verdict was not learnt: %+v", e)
	}
	apitest.Request(t, f, "DELETE", verdict, "", nil, 200).Body.Close()
	if e := explain(); e.Samples != 0 {
		t.Fatalf("undo revived training from before reset: %+v", e)
	}

	// What Studio learnt is kept until an event says the account's taste changed.
	if _, err := f.DB.Verdict(t.Context(), 1, city.ID, new("star")); err != nil {
		t.Fatal(err)
	}
	if e := explain(); e.Samples != 0 {
		t.Fatalf("learnt taste was recomputed without a change: %+v", e)
	}
	apitest.Request(t, f, "PUT", verdict, `{"verdict":"hide"}`, nil, 200).Body.Close()
	if e := explain(); e.Samples != 2 {
		t.Fatalf("learnt taste was not recomputed after a verdict: %+v", e)
	}
}

func TestTasteProfileSteersLearning(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var system atomic.Value
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			body, _ := io.ReadAll(r.Body)
			var input struct{ Messages []struct{ Content string } }
			if json.Unmarshal(body, &input) == nil && len(input.Messages) > 0 {
				system.Store(input.Messages[0].Content)
			}
			r.Body = io.NopCloser(strings.NewReader(string(body)))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	base := "/api/plugins/taste"
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "dream": noopPlugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true}, "dream": {Enabled: true}, "taste": {Enabled: true},
	})
	like := func(account int64, prompt string) {
		t.Helper()
		item, err := f.Files.Ingest(t.Context(), "steer:"+prompt, media.Input{
			Record: store.Media{AccountID: account, Kind: "image", MIME: "image/png", Prompt: prompt, Model: "fixture-image"},
			Body:   io.NopCloser(strings.NewReader(prompt)),
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.DB.Verdict(t.Context(), account, item.ID, new("star")); err != nil {
			t.Fatal(err)
		}
	}
	like(1, "misty forest lantern")
	like(1, "clown circus tent")
	like(1, "clownfish reef")
	type profile struct {
		Preferences taste.Preferences
		Learnt      struct {
			Samples int
			Liked   []struct{ Name, Kind string }
		}
	}
	read := func() profile {
		return apitest.ReadJSON[profile](t, apitest.Request(t, f, "GET", base+"/profile", "", nil, 200))
	}
	patch := func(body string) profile {
		t.Helper()
		return apitest.ReadJSON[profile](t, apitest.Request(t, f, "PATCH", base+"/profile", body, nil, 200))
	}
	names := func(p profile) string {
		var out []string
		for _, l := range p.Learnt.Liked {
			out = append(out, l.Kind+":"+l.Name)
		}
		return strings.Join(out, " ")
	}
	if p := read(); fmt.Sprint(p.Preferences.Areas) != "[dream suggestions]" || !strings.Contains(names(p), "words:clown") || !strings.Contains(names(p), "models:fixture-image") {
		t.Fatalf("wrong default profile: %+v", p)
	}

	for _, body := range []string{`{"areas":["imagine"]}`, `{"likes":{"text":"` + strings.Repeat("x", 4001) + `","refs":[]}}`,
		`{"likes":{"text":"","refs":[{"kind":"shapes","id":"0.67"}]}}`, `{"dislikes":{"text":"","refs":[{"kind":"people","id":"ann"}]}}`,
		`{"dislikes":{"text":"","refs":[{"kind":"words","id":"` + strings.Repeat("y", 81) + `"}]}}`, `{"never":["clown"]}`, `{"unknown":1}`} {
		apitest.Request(t, f, "PATCH", base+"/profile", body, nil, 400).Body.Close()
	}
	patch(`{"likes":{"text":" Warm palettes ","refs":[{"kind":"models","id":"fixture-image","never":true}]},
		"dislikes":{"text":"Busy scenes","refs":[{"kind":"models","id":"fixture-image"},{"kind":"tags","id":"Red Dress"},
		{"kind":"words","id":"Clown","never":true},{"kind":"words","id":"clown","never":true},{"kind":"words","id":" ","never":true}]}}`)
	// Liking a value takes it out of Dislikes, and the other way round.
	p := patch(`{"likes":{"text":"Warm palettes","refs":[{"kind":"shapes","id":"portrait"},{"kind":"words","id":"lantern"},{"kind":"tags","id":"red dress"}]}}`)
	patch(`{"dislikes":{"text":"Busy scenes","refs":[{"kind":"models","id":"fixture-image"},{"kind":"words","id":"Clown","never":true},{"kind":"words","id":"neon","never":true}]}}`)
	p = read()
	got := p.Preferences
	if got.Likes.Text != "Warm palettes" || fmt.Sprint(got.Likes.Refs) != "[{shapes portrait false false} {words lantern false false} {tags red dress false false}]" ||
		fmt.Sprint(got.Dislikes.Refs) != "[{models fixture-image false false} {words Clown true false} {words neon true false}]" || got.Dislikes.Text != "Busy scenes" {
		t.Fatalf("preferences not cleaned and saved: %+v", got)
	}
	if n := names(p); strings.Contains(n, "words:clown ") || strings.Contains(n, "lantern") || strings.Contains(n, "fixture-image") || !strings.Contains(n, "clownfish") {
		t.Fatalf("learnt kept picked or excluded traits, or excluded a different word: %s", n)
	}

	liked, err := taste.Inspiration(t.Context(), f.DB, plugintaste.Facts{}, 1, "dream")
	var prompts []string
	for _, l := range liked {
		prompts = append(prompts, l.Prompt)
	}
	if err != nil || fmt.Sprint(prompts) != "[clownfish reef misty forest lantern]" && fmt.Sprint(prompts) != "[misty forest lantern clownfish reef]" {
		t.Fatalf("Dream inspiration ignored never-marked dislikes or carried likes text: %q %v", prompts, err)
	}
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: f.DB, Models: config.Models{Embedding: radiancefake.EmbedModel}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		t.Fatal(err)
	}
	steering, err := tastes.Taste.Steering(t.Context(), 1, "dream")
	lines := strings.Join(steering.Lines(), "\n")
	if err != nil || !strings.Contains(lines, "What they like: Warm palettes") || !strings.Contains(lines, "What they dislike: Busy scenes") ||
		!strings.Contains(lines, "Never include these or anything equivalent, not even negated: Clown, neon") ||
		!strings.Contains(lines, "Use these models less: fixture-image") || !strings.Contains(lines, "Favorite shapes: Portrait") ||
		!strings.Contains(steering.Learnt, "Likes ") {
		t.Fatalf("wrong steering: %s %+v %v", lines, steering, err)
	}
	rewrite := func() string {
		apitest.Request(t, f, "POST", "/api/plugins/chat/assistant", `{"action":"rewrite","model":"`+radiancefake.ChatModel+`","prompt":"a forest"}`, nil, 200).Body.Close()
		sent, _ := system.Load().(string)
		return sent
	}
	if sent := rewrite(); !strings.Contains(sent, "Never include these or anything equivalent, not even negated: Clown, neon") || strings.Contains(sent, "Warm palettes") {
		t.Fatalf("the prompt writer missed never-marked dislikes, or used likes while its area is off: %s", sent)
	}
	patch(`{"areas":["dream","suggestions","writing"]}`)
	if sent := rewrite(); !strings.Contains(sent, "What they like: Warm palettes") || !strings.Contains(sent, "Favorite shapes: Portrait") {
		t.Fatalf("the prompt writer missed likes with its area on: %s", sent)
	}
	patch(`{"areas":["suggestions","writing"],"dislikes":{"text":"Busy scenes","refs":[{"kind":"words","id":"Clown","never":true}]}}`)
	if prompts, err := taste.Inspiration(t.Context(), f.DB, plugintaste.Facts{}, 1, "dream"); err != nil || len(prompts) != 0 {
		t.Fatalf("Dream used taste with its area off: %+v %v", prompts, err)
	}
	if steering, err := tastes.Taste.Steering(t.Context(), 1, "dream"); err != nil || steering.Likes.Text != "" || steering.Dislikes.Text != "" || fmt.Sprint(steering.Phrases()) != "[Clown]" {
		t.Fatalf("an area off still needs only what must never appear: %+v %v", steering, err)
	}

	other, err := f.DB.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	like(other.ID, "foreign lighthouse")
	apitest.Request(t, f, "POST", fmt.Sprintf("%s/accounts/%d/reset", base, other.ID), "", nil, 204).Body.Close()
	apitest.Request(t, f, "POST", base+"/accounts/999/reset", "", nil, 404).Body.Close()
	if prompts, err := taste.Inspiration(t.Context(), f.DB, plugintaste.Facts{}, other.ID, "dream"); err != nil || len(prompts) != 0 {
		t.Fatalf("administrator reset kept the account's learning: %+v %v", prompts, err)
	}
	if p := read(); p.Learnt.Samples != 3 {
		t.Fatalf("resetting another account touched this one: %+v", p)
	}

	apitest.Request(t, f, "POST", base+"/reset", "", nil, 204).Body.Close()
	if p := read(); p.Learnt.Samples != 0 || p.Preferences.Likes.Text != "Warm palettes" {
		t.Fatalf("Reset Learnt lost preferences or kept learning: %+v", p)
	}
	apitest.Request(t, f, "DELETE", base+"/profile", "", nil, 204).Body.Close()
	if p := read(); p.Preferences.Likes.Text != "" || len(p.Preferences.Dislikes.Refs) != 0 || fmt.Sprint(p.Preferences.Areas) != "[dream suggestions]" {
		t.Fatalf("Clear Profile kept preferences: %+v", p)
	}
}

// Composer's negative prompts reach Taste through the queue: on three days they make an avoidance,
// which its profile lists and Remove dismisses.
func TestTasteLearnsAvoidancesFromComposer(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	base := "/api/plugins/taste"
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"taste": taste.Plugin{}}, map[string]config.Plugin{"taste": {Enabled: true}})
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		for day := 1; day < 3; day++ {
			if _, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,negative_prompt)
				VALUES (1,'image','m','{}','done',?,0,'lens flare')`, time.Now().AddDate(0, 0, -day).UnixMilli()); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a harbour","negative":"lens flare"}}`, nil, 202).Body.Close()
	apitest.EventOf(t, events, "taste.changed")
	asks := func() []taste.Ask {
		return apitest.ReadJSON[struct{ Asks []taste.Ask }](t, apitest.Request(t, f, "GET", base+"/profile", "", nil, 200)).Asks
	}
	got := asks()
	if len(got) != 1 || got[0].Phrase != "lens flare" || got[0].Kind != "avoid" || got[0].Count != 3 {
		t.Fatalf("three days of one negative prompt: %+v", got)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("%s/asks/%d", base, got[0].ID), "", nil, 204).Body.Close()
	if got := asks(); len(got) != 0 {
		t.Fatalf("removed but still listed: %+v", got)
	}
	apitest.Request(t, f, "DELETE", base+"/asks/999", "", nil, 404).Body.Close()
}

type noopPlugin struct{}

func (noopPlugin) Configure(plugin.Services, map[string]any) (plugin.Contribution, error) {
	return plugin.Contribution{}, nil
}

func TestTasteObservesGalleryPurged(t *testing.T) {
	t.Parallel()
	contribution, err := (taste.Plugin{}).Configure(plugin.Services{Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if contribution.Observe["gallery.purged"] == nil {
		t.Fatal("Taste must observe gallery.purged to invalidate cached learnt profiles")
	}
}
