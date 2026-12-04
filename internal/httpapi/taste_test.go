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
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store"
)

func TestTasteRanksMediaAndResetsLearning(t *testing.T) {
	fakeFFmpeg(t)
	var embeddingCalls, captions atomic.Int64
	started, release := make(chan struct{}), make(chan struct{})
	var unblock sync.Once
	defer unblock.Do(func() { close(release) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/embeddings":
			embeddingCalls.Add(1)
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
			case "fixture-vision":
				if len(body.Messages) != 1 || !strings.Contains(string(body.Messages[0].Content), "data:image/webp;base64,") {
					http.Error(w, "caption request missing thumbnail", 400)
					return
				}
				if captions.Add(1) == 1 {
					close(started)
				}
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
				io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"soft light"}}]}`)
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
		"taste": {Enabled: true, Settings: map[string]any{"embedding-model": "fixture-embed", "caption-model": "fixture-vision"}},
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
		if _, err := tx.Exec("UPDATE media SET legacy_item_id=? WHERE id=?", "existing", forest.ID); err != nil {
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
		return readJSON[explanation](t, request(t, f, "GET", base+"/explain", "", nil, 200))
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
		t.Fatal("background caption did not start")
	}
	if list := rank(); len(list) != 2 || list[0].ID != city.ID || list[0].Score != 0 || list[1].Score != 0 {
		t.Fatalf("rank did not return neutral with the provider blocked: %+v", list)
	}
	if captions.Load() != 1 || embeddingCalls.Load() != 0 {
		t.Fatal("a rank request called the blocked provider")
	}
	unblock.Do(func() { close(release) })
	for range 3 {
		eventOf(t, events, "taste.vectors")
	}
	if list := rank(); len(list) != 2 || list[0].ID != forest.ID || list[0].Score <= 0 || list[1].Score >= 0 {
		t.Fatalf("unexpected ranking: %+v", list)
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
}
