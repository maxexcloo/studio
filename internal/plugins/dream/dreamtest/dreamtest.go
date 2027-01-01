// Package dreamtest builds the stores, results and chat models Dream's tests share.
package dreamtest

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	writertaste "github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/migrations"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// FakeChat serves one chat model in the given state, answering with replies in turn, and records
// what each chat was sent. A call that only names ideas gets some (ideastest.Reply) and isn't counted.
func FakeChat(t *testing.T, state string, replies ...string) (plugin.Services, accounts.Account, *[]string) {
	db, a := ScreenStore(t)
	var sent []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"writer","object":"model","state":"`+state+`","capabilities":{"chat":true,"reasoning":true,"grammar":true}},
				{"id":"h3","object":"model","state":"cold","metadata":{"family_name":"minimax_h3"},"capabilities":{"video_generation":true,"video_audio_shift":1}}]}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		reply, naming := ideastest.Reply(string(body))
		if !naming {
			sent = append(sent, string(body))
			reply = replies[min(len(sent), len(replies))-1]
		}
		chunk, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": reply}, "finish_reason": "stop"}}})
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: "+string(chunk)+"\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(upstream.Close)
	return plugin.Services{Store: db, Core: Tasted(db, radiance.New(upstream.URL, "")), Radiance: radiance.New(upstream.URL, ""), Assistant: &choosing.Assistant{}}, a, &sent
}

// H3Prompt is a motion prompt as the writer writes it for MiniMax H3, and H3Reply the writer's reply.
const H3Prompt = `integrated_multimodal_description: [Shot 1] Live-action, handheld, a medium shot of the woman in black leggings and a cropped gray hoodie shown in <Picture 1>, mid-stride on a wet beach boardwalk at dawn; the camera tracks beside her with small amplitude at medium speed as she slows to a stop at the railing. [Shot 2] At 00:04.000, the camera cuts to a close-up of her face as she catches her breath and turns to someone just out of frame; the woman with a bright, breathless voice (S1) says: <d>[English] One more lap, then coffee.</d>

overall_soundscape: Waves break below the boardwalk, her trainers slap the wet boards and gulls call overhead.

non_diegetic_music: N/A`

var H3Reply = Written(H3Prompt)

// Written is a writer's reply holding prompt.
func Written(prompt string) string {
	reply, _ := json.Marshal(map[string]string{"hook": "a storm coming", "prompt": prompt})
	return string(reply)
}

func InChat(chat string, more map[string]any) map[string]any {
	return with(map[string]any{"origin": "chat", "origin_ref": chat, "verdict": "star"}, more)
}

// ChatOrigin has Chat say an item made in a chat was followed by a request.
func ChatOrigin() *domains.Core {
	return domains.New(domains.Offers{Chats: domainstest.Chats{Traces: func(_, origin items.Media) []string {
		if origin.Origin != "chat" {
			return nil
		}
		return []string{plugin.ChatFollowed + "Then the storm breaks over " + origin.Prompt}
	}}})
}

// OtherModel makes a card's last side come from model b.
func OtherModel(tx *sql.Tx, card int64) error {
	_, err := tx.Exec("UPDATE jobs SET model='b' WHERE id=(SELECT max(job_id) FROM dream_jobs WHERE card_id=?)", card)
	return err
}

// NewScreenStore is a Dream store with Library's and Taste's tables, which a verdict reads.
var NewScreenStore = templateStore("dream screen", func(ctx context.Context, db *store.Store) error {
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		return err
	}
	if err := db.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		return err
	}
	return db.MigratePlugin(ctx, "dream", migrations.Files)
})

func ScreenStore(t *testing.T) (*store.Store, accounts.Account) {
	t.Helper()
	db := NewScreenStore(t)
	a, err := db.Accounts.SignIn(t.Context(), "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, a
}

// Tasted is the Taste plugin's slot over db, for a service a test builds, reading models from
// client, or from no Radiance when nil.
func Tasted(db *store.Store, client *radiance.Client) *domains.Core {
	if client == nil {
		client = radiance.New("", "")
	}
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: db, Radiance: client, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		panic(err)
	}
	return domains.New(tastes.Offers)
}

// NeverHats has the person mark hats never.
func NeverHats(t *testing.T, db *store.Store, account int64) {
	t.Helper()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := preferences.Edit(t.Context(), tx, account, preferences.PreferenceEdit{
			Dislikes: &writertaste.Side{Refs: []writertaste.Ref{{Kind: "words", ID: "hats", Never: true}}}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// AvoidHats has Studio learn that they ask for no hats, which is a dislike and no rule.
func AvoidHats(t *testing.T, db *store.Store, account int64) {
	t.Helper()
	for i := range 3 {
		if _, err := preferences.Heard(t.Context(), db, account, fmt.Sprintf("chat:c:%d", i), "no hats"); err != nil {
			t.Fatal(err)
		}
	}
}

func CastCharacter(t *testing.T, db *store.Store, account int64, c characters.Character) characters.Character {
	t.Helper()
	saved, err := db.Characters.SaveCharacter(t.Context(), account, c)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

// newDreamStore is a store with Dream's and Library's tables and the Taste tables Dream's build on.
var newDreamStore = templateStore("dream", func(ctx context.Context, db *store.Store) error {
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "CREATE TABLE taste_ratings(id INTEGER PRIMARY KEY); CREATE TABLE taste_profiles(account_id INTEGER PRIMARY KEY,value TEXT)")
		return err
	}); err != nil {
		return err
	}
	return db.MigratePlugin(ctx, "dream", migrations.Files)
})

func DreamStore(t *testing.T) (*store.Store, accounts.Account) {
	t.Helper()
	db := newDreamStore(t)
	a, err := db.Accounts.SignIn(t.Context(), "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, a
}

func Draws(n int, pick func(*rand.Rand) string) map[string]int {
	rng, out := Seeded(), map[string]int{}
	for range n {
		out[pick(rng)]++
	}
	return out
}

// LibraryLayer is under every one of Dream's databases, as Library's records cost more to write than Dream's
// tables. It shares its template with apitest's layer of that key.
var LibraryLayer = testsqlite.Layer{Key: "library", Migrate: library.Migrate}

// templateStore opens copies of one database holding Library's tables and what migrate adds to them.
func templateStore(key string, migrate func(context.Context, *store.Store) error) func(testing.TB) *store.Store {
	return func(t testing.TB) *store.Store {
		t.Helper()
		db, err := testsqlite.OpenLayered(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"), LibraryLayer, testsqlite.Layer{Key: key, Migrate: migrate})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(db.Close)
		return db
	}
}
