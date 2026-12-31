package assistant

import (
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
)

const houseGuide = "House guide: name the lens first."

// Writers of variations, of More Like This and of a storyboard read the target model's guide and what
// it does best, and More Like This the LoRAs its results run with.
func TestVariationsAndStoryboardsReadTheirModelsGuide(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		reply string
		write func(*Service, accounts.Account, items.Media) error
		want  []string
	}{
		"vary": {"", func(s *Service, a accounts.Account, item items.Media) error {
			_, err := s.Assist(t.Context(), a, Input{Action: "vary", Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: item.Prompt, LoRAs: []string{"netting"}})
			return err
		}, []string{"kn0t", "Shipyards at night"}},
		"more like this": {"", func(s *Service, a accounts.Account, item items.Media) error {
			queueing(t, s)
			a.Access.Features["loras"] = true
			_, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Count: 1, Model: "cloud/talker"})
			return err
		}, []string{"kn0t", "Shipyards at night"}},
		"storyboard": {`{"title":"Out","shots":[{"prompt":"A sailor casts off.","camera":"wide","seconds":5,"characters":[]}]}`, func(s *Service, a accounts.Account, _ items.Media) error {
			if err := s.Store.Settings.SaveWork(t.Context(), a, settings.WorkDefaults{TextModel: "cloud/talker"}, nil); err != nil {
				return err
			}
			_, err := s.writeShots(t.Context(), a, domains.ShotBrief{Brief: "A sailor leaves", Count: 1, ImageModel: radiancefake.ImageModel, VideoModel: radiancefake.VideoModel})
			return err
		}, []string{"guide for " + radiancefake.ImageModel, "guide for " + radiancefake.VideoModel, "write plain prose"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, item, asked := openStudio(t, c.reply)
			if err := c.write(s, a, item); err != nil {
				t.Fatal(err)
			}
			if len(*asked) == 0 {
				t.Fatal("no writer was asked")
			}
			last := (*asked)[len(*asked)-1]
			told(t, name, last[0].Content+last[1].Content, append(c.want, houseGuide), nil)
		})
	}
}

// A storyboard's clip for a model with a format of its own is put into it, opening on its still; a
// prompt already in it, or for another model, runs as it is.
func TestStoryboardClipsTakeTheirModelsFormat(t *testing.T) {
	t.Parallel()
	const formatted = "integrated_multimodal_description: [Shot 1] The sailor shown in <Picture 1> casts off.\\n\\noverall_soundscape: Gulls.\\n\\nnon_diegetic_music: N/A"
	s, a, item, asked := openStudio(t, `{"prompt":"`+formatted+`"}`)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"data":[{"id":"h3","object":"model","state":"cold","metadata":{"family_name":"minimax_h3"},"capabilities":{"video_generation":true,"video_audio_shift":1}},
			{"id":"plain","object":"model","state":"cold","metadata":{"family_name":"ltx2"},"capabilities":{"video_generation":true}}]}`)
	}))
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	if err := s.Store.Settings.SaveWork(t.Context(), a, settings.WorkDefaults{TextModel: "cloud/talker"}, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,version,uncensored) VALUES (0,'guides','minimax_h3','H3','','{"instruction":"` + houseGuide + `"}',1,0)
			ON CONFLICT DO UPDATE SET data=excluded.data`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	const prompt = "A sailor casts off, wide shot"
	clip := func(model, prompt string) (string, string) {
		t.Helper()
		got, writer, err := s.Clip(t.Context(), a, domains.ClipBrief{Prompt: prompt, Model: model, Still: item.ID, Seconds: 5})
		if err != nil {
			t.Fatal(err)
		}
		return got, writer
	}
	if got, writer := clip("plain", prompt); got != prompt || writer != "" || len(*asked) != 0 {
		t.Fatalf("a model that takes prose got %q by %q after %d asks", got, writer, len(*asked))
	}
	got, writer := clip("h3", prompt)
	if !strings.HasPrefix(got, h3.FirstFrame) || !motion.Adapted(got, models.Prompting{Format: h3.Sections}) || writer == "" || len(*asked) != 1 {
		t.Fatalf("the clip runs %q by %q after %d asks", got, writer, len(*asked))
	}
	told(t, "clip", (*asked)[0][0].Content, []string{prompt, houseGuide, "one continuous take.", "as calm or as wild as it is"}, []string{"Shape this clip as", "Lean toward this energy", "cuts are asked for", "on cuts", "[Shot 2]"})
	if again, _ := clip("h3", got); again != got || len(*asked) != 1 {
		t.Errorf("a prompt already in the format was written again: %q", again)
	}
}
