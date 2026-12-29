package assistant

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	calmCaption = "An old sailor mends a net on a still pier at dawn"
	kiteClip    = "A kite snaps its string and sails over the lighthouse while gulls wheel round it."
	lanternShot = "A lantern market under a glass dome at midnight"
)

// openStudio is a tasted service with a Library holding a LoRA, a video and image model's guides
// and, in the gallery, a calm picture beside an earlier picture and clip.
func openStudio(t *testing.T, replies ...string) (*Service, store.Account, store.Media, *[][]radiance.ChatMessage) {
	t.Helper()
	s, a, asked := tasted(t, replies...)
	a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	models, err := s.Radiance.Catalogue(t.Context(), s.Store, a)
	if err != nil {
		t.Fatal(err)
	}
	var item store.Media
	for _, m := range []store.Media{
		{Kind: "image", MIME: "image/png", Prompt: lanternShot},
		{Kind: "video", MIME: "video/mp4", Prompt: kiteClip},
		{Kind: "image", MIME: "image/png", Prompt: "A sailor on a pier", Caption: calmCaption, Model: radiancefake.ImageModel,
			Settings: store.Settings{LoRAs: []store.LoRA{{Name: "netting", Strength: .8}}}},
	} {
		item = m
		item.AccountID, item.Width, item.Height, item.Path = a.ID, 8, 8, "p"
		if _, err := s.Store.IngestMedia(t.Context(), m.Prompt, &item); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE media SET caption=? WHERE id=?", calmCaption, item.ID); err != nil {
			return err
		}
		add := func(kind, id, description, data string) error {
			_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,version,uncensored) VALUES (0,?,?,?,?,?,1,0)
				ON CONFLICT DO UPDATE SET description=excluded.description, data=excluded.data`, kind, id, id, description, data)
			return err
		}
		if err := add("loras", "netting", "Knotted rope textures", `{"triggers":["kn0t"]}`); err != nil {
			return err
		}
		for _, model := range []string{radiancefake.ImageModel, radiancefake.VideoModel} {
			if err := add("guides", radiance.Kin(models, model)[0], "", `{"instruction":"House guide: name the lens first."}`); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if item, err = s.Store.Media(t.Context(), a.ID, item.ID); err != nil {
		t.Fatal(err)
	}
	return s, a, item, asked
}

// told checks a writer was told every one of want and none of no.
func told(t *testing.T, name, text string, want, no []string) {
	t.Helper()
	for _, w := range want {
		if !strings.Contains(text, w) {
			t.Errorf("%s: the writer isn't told %q", name, w)
		}
	}
	for _, n := range no {
		if strings.Contains(text, n) {
			t.Errorf("%s: the writer is told %q", name, n)
		}
	}
	if t.Failed() {
		t.Log(text)
	}
}

// drawnIdeas are the lines Studio's own draws put to a motion writer.
func drawnIdeas() []string {
	return slices.Concat(motion.Stories, motion.ImageStories, motion.Tones, motion.Cameras, motion.Speeches)
}

func TestOpenAnimateTemplatesFollowThePictureNotADraw(t *testing.T) {
	t.Parallel()
	for theme, fresh := range map[string]bool{"animate:best-fit": false, "animate:surprise-me": true} {
		s, a, item, asked := openStudio(t, `{"prompt":"The sailor draws the twine through the net as gulls lift off the pier."}`)
		res, err := s.Animate(t.Context(), a, AnimateInput{IDs: []int64{item.ID}, Model: "cloud/talker", GenerationModel: radiancefake.VideoModel, Theme: theme,
			Seconds: 5, Modifiers: []string{"animate:handheld"}, LoRAs: []store.LoRA{{Name: "netting", Strength: .8}}}, false)
		if err != nil || res.Prompts[0].Error != "" {
			t.Fatalf("%s: %+v %v", theme, res, err)
		}
		ask := (*asked)[0]
		want := []string{"First read what is really in it", "as calm or as wild as it is", "House guide: name the lens first.", "Shipyards at night", "Knotted rope textures", "kn0t", "The camera is handheld"}
		no := append(drawnIdeas(), "\n- Chase: ", "spilled, chased, broken", "Choose the one approach below")
		if fresh {
			want = append(want, "sails over the lighthouse")
		} else {
			no = append(no, "sails over the lighthouse")
		}
		told(t, theme, ask[0].Content, want, no)
		if !strings.Contains(ask[1].Content, calmCaption) {
			t.Errorf("%s: the writer isn't shown the picture's caption: %s", theme, ask[1].Content)
		}
	}
}

func TestOpenChangeTemplatesRewriteFromThePicture(t *testing.T) {
	t.Parallel()
	for template, fresh := range map[string]bool{"change:best-fit": false, "change:surprise-me": true} {
		for _, mode := range []ChangeAction{ActionEdit, ActionRecreate} {
			name := template + " " + string(mode)
			s, a, item, asked := openStudio(t, `{"prompt":"An old sailor in tarred canvas mends a net by lamplight"}`)
			draft, err := s.Assist(t.Context(), a, Input{Action: "ask-change", Model: "cloud/talker", GenerationModel: radiancefake.ImageModel,
				MediaID: item.ID, Prompt: item.Prompt, TemplateID: template, Mode: mode})
			var prompt string
			if err != nil || json.Unmarshal(draft.Patch["prompt"], &prompt) != nil || prompt == "" {
				t.Fatalf("%s: %+v %v", name, draft, err)
			}
			ask := (*asked)[0]
			want := []string{calmCaption, "House guide: name the lens first.", "Shipyards at night", "never who or what the picture shows", "Knotted rope textures", "kn0t"}
			no := []string{"Choices drawn", "chosen approach's name"}
			if mode == ActionRecreate {
				want, no = append(want, "the whole prompt, written again"), append(no, prompts.InPlace)
			} else {
				want = append(want, prompts.Edit)
			}
			if fresh {
				want = append(want, lanternShot)
			} else {
				no = append(no, lanternShot)
			}
			told(t, name, ask[0].Content, want, no)
			if !strings.Contains(ask[1].Content, "rich and specific") || strings.Contains(ask[1].Content, "\n- ") {
				t.Errorf("%s: directed with %q", name, ask[1].Content)
			}
		}
	}
}

// Several clips of one picture at once are told apart, as nothing drawn does it.
func TestOpenClipsOfOnePictureDiffer(t *testing.T) {
	t.Parallel()
	b := animateBrief{open: true}
	seen := map[string]bool{}
	for i := range 3 {
		seen[b.take(i, 3)] = true
	}
	if len(seen) != 3 || seen[""] || b.take(0, 1) != "" || (animateBrief{}).take(1, 3) != "" {
		t.Errorf("takes: %v", seen)
	}
}

// Enhance and Creative write to the model's guide from the prompt alone, with nothing drawn.
func TestEnhanceAndCreativeFollowTheGuide(t *testing.T) {
	t.Parallel()
	for _, level := range []string{"improve:enhance", "improve:creative"} {
		var first string
		for range 2 {
			s, a, _, asked := openStudio(t, `{"text":"An old sailor mends a net"}`)
			s.Enabled = func(string) bool { return false }
			if _, err := s.Assist(t.Context(), a, Input{Action: "rewrite", Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: "a sailor", TemplateID: level}); err != nil {
				t.Fatal(err)
			}
			text := (*asked)[0][0].Content
			told(t, level, text, []string{"House guide: name the lens first.", "as full and detailed as the model's guide asks"}, []string{"Choices drawn", "a smudge"})
			if first != "" && text != first {
				t.Errorf("%s: two writes of one prompt were told different things", level)
			}
			first = text
		}
	}
}
