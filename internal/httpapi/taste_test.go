package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestTasteRanksMediaAndResetsLearning(t *testing.T) {
	fakeFFmpeg(t)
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
			for i := len(input.Input) - 1; i >= 0; i-- {
				text := input.Input[i]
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
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Fern in the forest\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			default:
				http.NotFound(w, r)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer func() { unblock.Do(func() { close(release) }); upstream.Close() }()

	base := "/api/plugins/taste"
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"taste": taste.Plugin{}}, map[string]config.Plugin{
		"taste": {Enabled: true},
	})
	put := func(account int64, prompt string) store.Media {
		t.Helper()
		item, err := f.files.Ingest(t.Context(), "taste:"+prompt, media.Input{
			Record: store.Media{AccountID: account, Kind: "image", MIME: "image/png", Prompt: prompt, Model: "fixture-image", SetID: "fixture-set", Params: json.RawMessage("{}")},
			Body:   io.NopCloser(strings.NewReader(prompt)),
		})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	forest, city := put(1, "misty forest"), put(1, "city skyline")
	other, err := f.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	secret := put(other.ID, "foreign subject")
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		// The gallery describer's caption is what Taste embeds beside the prompt.
		if _, err := tx.Exec("UPDATE media SET legacy_item_id=?,caption='soft light' WHERE id=?", "existing", forest.ID); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO legacy_import_records VALUES
		    ('taste:fixture',1,'taste','{"signals":[{"kind":"like","itemId":"existing","prompt":"misty forest"},{"kind":"dislike","itemId":"removed","prompt":"city skyline"},{"kind":"unlike","itemId":"old"},{"kind":"like","itemId":"old","prompt":"old castle"}]}'),
		    ('taste:other',?,'taste','{"signals":[{"kind":"like","prompt":"foreign subject"}]}')`, other.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	type explanation struct {
		Samples         int
		Liked, Disliked []struct{ Name string }
	}
	explain := func() explanation {
		return readJSON[struct{ Learnt explanation }](t, request(t, f, "GET", base+"/profile", "", nil, 200)).Learnt
	}
	if e := explain(); e.Samples != 1 || len(e.Disliked) == 0 || len(e.Liked) != 0 {
		t.Fatalf("legacy verdict or undo lost: %+v", e)
	}

	verdict := fmt.Sprintf("/api/media/%d/verdict", forest.ID)
	request(t, f, "PUT", verdict, `{"verdict":"like"}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	pair := fmt.Sprintf(`{"winnerId":%d,"otherId":%d}`, forest.ID, city.ID)
	vote := readJSON[struct{ ID int64 }](t, request(t, f, "POST", base+"/ratings", pair, nil, 201))
	eventOf(t, events, "taste.changed")
	request(t, f, "POST", base+"/ratings", fmt.Sprintf(`{"winnerId":%d,"otherId":%d}`, forest.ID, secret.ID), nil, 404).Body.Close()
	request(t, f, "POST", base+"/rank", fmt.Sprintf(`{"ids":[%d]}`, secret.ID), nil, 404).Body.Close()
	if e := explain(); e.Samples != 3 {
		t.Fatalf("wrong training sample count: %+v", e)
	}

	rank := func() []struct {
		ID    int64
		Score float64
	} {
		return readJSON[struct {
			Items []struct {
				ID    int64
				Score float64
			}
		}](t,
			request(t, f, "POST", base+"/rank", fmt.Sprintf(`{"ids":[%d,%d]}`, city.ID, forest.ID), nil, 200)).Items
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("background embedding did not start")
	}
	if list := rank(); len(list) != 2 || list[0].ID != city.ID || list[0].Score != 0 || list[1].Score != 0 {
		t.Fatalf("rank did not return neutral with the provider blocked: %+v", list)
	}
	if embeddingCalls.Load() != 1 {
		t.Fatal("a rank request called the blocked provider")
	}
	unblock.Do(func() { close(release) })
	for ranked := false; !ranked; {
		eventOf(t, events, "taste.vectors")
		list := rank()
		ranked = len(list) == 2 && list[0].ID == forest.ID && list[0].Score > 0 && list[1].Score < 0
	}
	suggestion := readJSON[struct{ Text string }](t, request(t, f, "POST", base+"/prompts", `{"model":"fixture-chat"}`, nil, 200))
	if !strings.Contains(suggestion.Text, "forest") {
		t.Fatalf("unrelated proposal: %+v", suggestion)
	}

	request(t, f, "DELETE", fmt.Sprintf("%s/ratings/%d", base, vote.ID), "", nil, 204).Body.Close()
	set := readJSON[struct{ ID int64 }](t, request(t, f, "POST", base+"/ratings", `{"setId":"fixture-set","score":-0.5}`, nil, 201))
	if e := explain(); e.Samples != 4 {
		t.Fatalf("wrong set evidence: %+v", e)
	}
	request(t, f, "DELETE", fmt.Sprintf("%s/ratings/%d", base, set.ID), "", nil, 204).Body.Close()
	request(t, f, "DELETE", base+"/profile", "", nil, 204).Body.Close()
	if e := explain(); e.Samples != 0 {
		t.Fatalf("reset retained training: %+v", e)
	}

	request(t, f, "PUT", verdict, `{"verdict":"dislike"}`, nil, 200).Body.Close()
	if e := explain(); e.Samples != 1 || len(e.Liked) != 0 {
		t.Fatalf("new verdict was not learnt: %+v", e)
	}
	request(t, f, "DELETE", verdict, "", nil, 200).Body.Close()
	if e := explain(); e.Samples != 0 {
		t.Fatalf("undo revived training from before reset: %+v", e)
	}
	if list := rank(); list[0].ID != city.ID || list[0].Score != 0 || list[1].Score != 0 {
		t.Fatalf("reset did not clear ranking: %+v", list)
	}

	// What Studio learnt is kept until an event says the account's taste changed.
	if _, err := f.db.Verdict(t.Context(), 1, city.ID, new("like")); err != nil {
		t.Fatal(err)
	}
	if e := explain(); e.Samples != 0 {
		t.Fatalf("learnt taste was recomputed without a change: %+v", e)
	}
	request(t, f, "PUT", verdict, `{"verdict":"dislike"}`, nil, 200).Body.Close()
	if e := explain(); e.Samples != 2 {
		t.Fatalf("learnt taste was not recomputed after a verdict: %+v", e)
	}
}

func TestTasteProfileSteersLearning(t *testing.T) {
	fakeFFmpeg(t)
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true}, "taste": {Enabled: true},
	})
	like := func(account int64, prompt string) {
		t.Helper()
		item, err := f.files.Ingest(t.Context(), "steer:"+prompt, media.Input{
			Record: store.Media{AccountID: account, Kind: "image", MIME: "image/png", Prompt: prompt, Model: "fixture-image", Params: json.RawMessage("{}")},
			Body:   io.NopCloser(strings.NewReader(prompt)),
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.db.Verdict(t.Context(), account, item.ID, new("like")); err != nil {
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
	read := func() profile { return readJSON[profile](t, request(t, f, "GET", base+"/profile", "", nil, 200)) }
	patch := func(body string) profile {
		t.Helper()
		return readJSON[profile](t, request(t, f, "PATCH", base+"/profile", body, nil, 200))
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
		`{"likes":{"text":"","refs":[{"kind":"shapes","id":"wide"}]}}`, `{"dislikes":{"text":"","refs":[{"kind":"people","id":"ann"}]}}`,
		`{"dislikes":{"text":"","refs":[{"kind":"words","id":"` + strings.Repeat("y", 81) + `"}]}}`, `{"never":["clown"]}`, `{"unknown":1}`} {
		request(t, f, "PATCH", base+"/profile", body, nil, 400).Body.Close()
	}
	patch(`{"likes":{"text":" Warm palettes ","refs":[{"kind":"models","id":"fixture-image","never":true}]},
		"dislikes":{"text":"Busy scenes","refs":[{"kind":"models","id":"fixture-image"},{"kind":"tags","id":"Red Dress"},
		{"kind":"words","id":"Clown","never":true},{"kind":"words","id":"clown","never":true},{"kind":"words","id":" ","never":true}]}}`)
	// Liking a value takes it out of Dislikes, and the other way round.
	p := patch(`{"likes":{"text":"Warm palettes","refs":[{"kind":"shapes","id":"0.666"},{"kind":"words","id":"lantern"},{"kind":"tags","id":"red dress"}]}}`)
	patch(`{"dislikes":{"text":"Busy scenes","refs":[{"kind":"models","id":"fixture-image"},{"kind":"words","id":"Clown","never":true},{"kind":"words","id":"neon","never":true}]}}`)
	p = read()
	got := p.Preferences
	if got.Likes.Text != "Warm palettes" || fmt.Sprint(got.Likes.Refs) != "[{shapes 0.67 false} {words lantern false} {tags red dress false}]" ||
		fmt.Sprint(got.Dislikes.Refs) != "[{models fixture-image false} {words Clown true} {words neon true}]" || got.Dislikes.Text != "Busy scenes" {
		t.Fatalf("preferences not cleaned and saved: %+v", got)
	}
	if n := names(p); strings.Contains(n, "words:clown ") || strings.Contains(n, "lantern") || strings.Contains(n, "fixture-image") || !strings.Contains(n, "clownfish") {
		t.Fatalf("learnt kept picked or excluded traits, or excluded a different word: %s", n)
	}

	prompts, err := taste.Inspiration(t.Context(), f.db, 1, "dream")
	if err != nil || fmt.Sprint(prompts) != "[clownfish reef misty forest lantern]" && fmt.Sprint(prompts) != "[misty forest lantern clownfish reef]" {
		t.Fatalf("Dream inspiration ignored never-marked dislikes or carried likes text: %q %v", prompts, err)
	}
	steering, err := taste.SteeringFor(t.Context(), f.db, 1, "dream")
	lines := strings.Join(steering.Lines(), "\n")
	if err != nil || !strings.Contains(lines, "What they like: Warm palettes") || !strings.Contains(lines, "What they dislike: Busy scenes") ||
		!strings.Contains(lines, "Never include these or anything equivalent: Clown, neon") ||
		!strings.Contains(lines, "Use these models less: fixture-image") || !strings.Contains(lines, "Favourite shapes: Portrait 2:3") ||
		!strings.Contains(steering.Learnt, "Likes ") {
		t.Fatalf("wrong steering: %s %+v %v", lines, steering, err)
	}
	rewrite := func() string {
		request(t, f, "POST", "/api/plugins/chat/assistant", `{"action":"rewrite","model":"`+radiancefake.ChatModel+`","prompt":"a forest"}`, nil, 200).Body.Close()
		sent, _ := system.Load().(string)
		return sent
	}
	if sent := rewrite(); !strings.Contains(sent, "Never include these or anything equivalent: Clown, neon") || strings.Contains(sent, "Warm palettes") {
		t.Fatalf("the prompt writer missed never-marked dislikes, or used likes while its area is off: %s", sent)
	}
	patch(`{"areas":["dream","suggestions","writing"]}`)
	if sent := rewrite(); !strings.Contains(sent, "What they like: Warm palettes") || !strings.Contains(sent, "Favourite shapes: Portrait 2:3") {
		t.Fatalf("the prompt writer missed likes with its area on: %s", sent)
	}
	patch(`{"areas":["suggestions","writing"],"dislikes":{"text":"Busy scenes","refs":[{"kind":"words","id":"Clown","never":true}]}}`)
	if prompts, err := taste.Inspiration(t.Context(), f.db, 1, "dream"); err != nil || len(prompts) != 0 {
		t.Fatalf("Dream used taste with its area off: %q %v", prompts, err)
	}
	if steering, err := taste.SteeringFor(t.Context(), f.db, 1, "dream"); err != nil || steering.Likes.Text != "" || steering.Dislikes.Text != "" || fmt.Sprint(steering.Phrases()) != "[Clown]" {
		t.Fatalf("an area off still needs only what must never appear: %+v %v", steering, err)
	}

	other, err := f.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	like(other.ID, "foreign lighthouse")
	request(t, f, "POST", fmt.Sprintf("%s/accounts/%d/reset", base, other.ID), "", nil, 204).Body.Close()
	request(t, f, "POST", base+"/accounts/999/reset", "", nil, 404).Body.Close()
	if prompts, err := taste.Inspiration(t.Context(), f.db, other.ID, "dream"); err != nil || len(prompts) != 0 {
		t.Fatalf("administrator reset kept the account's learning: %q %v", prompts, err)
	}
	if p := read(); p.Learnt.Samples != 3 {
		t.Fatalf("resetting another account touched this one: %+v", p)
	}

	request(t, f, "POST", base+"/reset", "", nil, 204).Body.Close()
	if p := read(); p.Learnt.Samples != 0 || p.Preferences.Likes.Text != "Warm palettes" {
		t.Fatalf("Reset Learnt lost preferences or kept learning: %+v", p)
	}
	request(t, f, "DELETE", base+"/profile", "", nil, 204).Body.Close()
	if p := read(); p.Preferences.Likes.Text != "" || len(p.Preferences.Dislikes.Refs) != 0 || fmt.Sprint(p.Preferences.Areas) != "[dream suggestions]" {
		t.Fatalf("Clear Profile kept preferences: %+v", p)
	}
}
