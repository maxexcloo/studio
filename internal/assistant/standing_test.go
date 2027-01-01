package assistant

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Suggestions saved before a word was marked Never leave out those naming it as a menu opens, without asking a
// writer, and are written again only once none is left. What the prompt being changed names stands.
func TestSavedSuggestionsKeepToNever(t *testing.T) {
	t.Parallel()
	const (
		hat     = `{"label":"Hat On","brief":"wide brim","request":"She puts on a wide hat."}`
		labels  = `{"label":"Sun Hats","brief":"on the table","request":"Something is set on the table."}`
		fog     = `{"label":"Fog In","brief":"low sea mist","request":"Low mist rolls in."}`
		written = `{"steps":[{"label":"Add Rain","request":"Rain falls."}],"motion":[{"label":"Rain In","brief":"soft rain","beats":["Rain begins to fall."],"camera":"The camera holds."}]}`
	)
	for name, c := range map[string]struct {
		prompt, saved string
		never         bool
		want          string
	}{
		"nothing marked":          {"a sailor", hat + "," + fog, false, "Hat On, Fog In"},
		"one named":               {"a sailor", hat + "," + labels + "," + fog, true, "Fog In"},
		"the prompt has it":       {"a sailor in a hat", hat + "," + fog, true, "Hat On, Fog In"},
		"none left to be offered": {"a sailor", hat + "," + labels, true, ""},
	} {
		for _, mode := range []rewriting.Action{rewriting.ActionEdit, rewriting.ActionAnimate} {
			t.Run(name+" "+string(mode), func(t *testing.T) {
				t.Parallel()
				asked := 0
				s, a, item, events := menuWriter(t, func(context.Context) (string, error) {
					asked++
					return written, nil
				})
				if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
					_, err := tx.ExecContext(t.Context(), "UPDATE media SET prompt=? WHERE id=?", c.prompt, item.ID)
					return err
				}); err != nil {
					t.Fatal(err)
				}
				item.Prompt = c.prompt
				steps, motion := "["+c.saved+"]", "[]"
				if mode == rewriting.ActionAnimate {
					steps, motion = motion, steps
				}
				from := steadyContext(s.combineContext(t.Context(), a.ID, item, ""))
				if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
					_, err := tx.ExecContext(t.Context(), `INSERT INTO media_suggestions(media_id,account_id,mode,context,steps_json,motion_json,context_hash,updated_at)
						VALUES (?,?,?,'',?,?,?,0)`, item.ID, a.ID, string(mode), steps, motion, int64(from))
					return err
				}); err != nil {
					t.Fatal(err)
				}
				if c.never {
					s.Enabled = func(id string) bool { return id == "taste" }
					s.Core = domains.New(domains.Offers{Taste: noHats.Taste(), Chats: s.Chats()})
				}
				if c.want == "" {
					opened(t, s, a, item, mode, 202)
					fresh := <-events
					s.wg.Wait()
					if got := said(fresh.Steps) + said(fresh.Motion); asked == 0 || !strings.HasPrefix(got, "Add Rain") && !strings.HasPrefix(got, "Rain In") {
						t.Errorf("written again as %q, asked %d times", got, asked)
					}
					return
				}
				for range 2 {
					got := opened(t, s, a, item, mode, 200)
					if said(got.Steps)+said(got.Motion) != c.want {
						t.Errorf("offers %q and %q, want %q", said(got.Steps), said(got.Motion), c.want)
					}
					for _, step := range append(got.Steps, got.Motion...) {
						if step.Label == "Fog In" && step.Brief != "Low sea mist" {
							t.Errorf("the line under it reads %q", step.Brief)
						}
					}
				}
				if asked != 0 {
					t.Errorf("a writer was asked %d times", asked)
				}
			})
		}
	}
}

func said(steps []suggesting.Step) string {
	labels := make([]string, len(steps))
	for i, step := range steps {
		labels[i] = step.Label
	}
	return strings.Join(labels, ", ")
}

// A recreation saved before a word was marked Never is written again if it names it, but for what the
// picture shows, and leaves out a LoRA marked since.
func TestASavedRecreationKeepsToNever(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	never := func(refs ...taste.Ref) *domains.Core {
		return domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: refs}}}})
	}
	hats, ink := taste.Ref{Kind: "words", ID: "hats", Never: true}, taste.Ref{Kind: "loras", ID: "ink", Never: true}
	for name, c := range map[string]struct {
		description string
		core        *domains.Core
		prompt      string
		loras       int
	}{
		"nothing marked":       {"A sailor.", never(), "a sailor in a wide hat", 2},
		"a word marked":        {"A sailor.", never(hats), "", 0},
		"the picture shows it": {"A sailor in a hat.", never(hats), "a sailor in a wide hat", 2},
		"a LoRA marked":        {"A sailor.", never(ink), "a sailor in a wide hat", 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, _ := replying(t)
			s.Enabled, s.Core = func(id string) bool { return id == "taste" }, c.core
			s.Radiance = radiance.New(upstream.URL, "")
			a.Access.AllModels = true
			item := unpromptedItem(t, s, a)
			if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
				_, err := tx.ExecContext(t.Context(), "INSERT INTO chat_recreations VALUES (?,?,?,?)", item.ID, radiancefake.ImageModel, c.description,
					fmt.Sprintf(`{"mediaId":%d,"model":%q,"prompt":"a sailor in a wide hat","loras":[{"name":"ink","strength":1},{"name":"soft","strength":1}]}`, item.ID, radiancefake.ImageModel))
				return err
			}); err != nil {
				t.Fatal(err)
			}
			got, err := s.recreatable(t.Context(), a, item.ID, radiancefake.ImageModel)
			if err != nil || got.saved.Prompt != c.prompt || len(got.saved.LoRAs) != c.loras || got.description != c.description {
				t.Errorf("read back %+v of %q: %v", got.saved, got.description, err)
			}
		})
	}
}

// A LoRA marked Never, by its name or its role, isn't suggested, even where the writer names it.
func TestSuggestedLoRAsKeepToNever(t *testing.T) {
	t.Parallel()
	facts := taste.Facts{Role: func(string) string { return "style" }}
	for name, c := range map[string]struct {
		never []taste.Ref
		want  int
	}{
		"nothing marked": {nil, 1},
		"another marked": {[]taste.Ref{{Kind: "loras", ID: "ink", Never: true}}, 1},
		"its name":       {[]taste.Ref{{Kind: "loras", ID: radiancefake.Adapter, Never: true}}, 0},
		"its role":       {[]taste.Ref{{Kind: "roles", ID: "style", Never: true}}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, _ := replying(t, `{"loras":[{"name":"`+radiancefake.Adapter+`","strength":0.8,"reason":"It suits."}]}`)
			offerLoRA(t, s)
			a.Access.Features["loras"] = true
			s.Enabled = func(id string) bool { return id == "taste" }
			s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: c.never}}, Knows: facts}})
			draft, err := s.suggestLoRAs(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: "a lantern"})
			if err != nil || len(draft.LoRAs) != c.want {
				t.Errorf("suggested %+v, want %d: %v", draft.LoRAs, c.want, err)
			}
		})
	}
}

func unpromptedItem(t *testing.T, s *Service, a accounts.Account) items.Media {
	t.Helper()
	item := items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png"}
	if _, err := s.Store.Items.IngestMedia(t.Context(), "fixture", &item); err != nil {
		t.Fatal(err)
	}
	return item
}
