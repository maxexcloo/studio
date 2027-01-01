package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

const (
	calmCaption = "An old sailor mends a net on a still pier at dawn"
	kiteClip    = "A kite snaps its string and sails over the lighthouse while gulls wheel round it."
	lanternShot = "A lantern market under a glass dome at midnight"
)

// openStudio is a tasted service with a Library holding a LoRA, a video and image model's guides
// and, in the gallery, a calm picture beside an earlier picture and clip.
func openStudio(t *testing.T, replies ...string) (*Service, accounts.Account, items.Media, *[][]radiance.ChatMessage) {
	t.Helper()
	s, a, asked := tasted(t, replies...)
	a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	models, err := s.Radiance.Catalogue(t.Context(), s.Store.Models, a)
	if err != nil {
		t.Fatal(err)
	}
	var item items.Media
	for _, m := range []items.Media{
		{Kind: "image", MIME: "image/png", Prompt: lanternShot},
		{Kind: "video", MIME: "video/mp4", Prompt: kiteClip},
		{Kind: "image", MIME: "image/png", Prompt: "A sailor on a pier", Caption: calmCaption, Model: radiancefake.ImageModel,
			Settings: provenance.Settings{LoRAs: []provenance.LoRA{{Name: "netting", Strength: .8}}}},
	} {
		item = m
		item.AccountID, item.Width, item.Height, item.Path = a.ID, 8, 8, "p"
		if _, err := s.Store.Items.IngestMedia(t.Context(), m.Prompt, &item); err != nil {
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
	if item, err = s.Store.Items.Media(t.Context(), a.ID, item.ID); err != nil {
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

func TestOpenAnimateTemplatesFollowThePictureNotADraw(t *testing.T) {
	t.Parallel()
	for theme, fresh := range map[string]bool{"animate:best-fit": false, "animate:surprise-me": true} {
		s, a, item, asked := openStudio(t, `{"prompt":"The sailor draws the twine through the net as gulls lift off the pier."}`)
		res, err := s.Animate(t.Context(), a, AnimateInput{IDs: []int64{item.ID}, Model: "cloud/talker", GenerationModel: radiancefake.VideoModel, Theme: theme,
			Seconds: 5, Modifiers: []string{"animate:handheld"}, LoRAs: []provenance.LoRA{{Name: "netting", Strength: .8}}}, false)
		if err != nil || res.Prompts[0].Error != "" {
			t.Fatalf("%s: %+v %v", theme, res, err)
		}
		// The first call names ideas, which the picture leads too.
		naming, ask := (*asked)[0], (*asked)[len(*asked)-1]
		told(t, theme+" ideas", naming[0].Content+naming[1].Content, []string{"House guide: name the lens first.", "Shipyards at night", calmCaption}, nil)
		if steps := res.Prompts[0].Steps; len(steps) != 2 || steps[0].Step != provenance.StepIdea || !strings.Contains(ask[0].Content+ask[1].Content, steps[0].Prompt) {
			t.Errorf("%s: the clip should be written from its idea: %+v", theme, steps)
		}
		want := []string{"as quiet or as wild as the scene", "House guide: name the lens first.", "Shipyards at night", "Knotted rope textures", "kn0t", "The camera is handheld"}
		no := []string{"\n- Chase: ", "spilled, chased, broken", "Choose the one approach below"}
		if fresh {
			want = append(want, "a detail only this picture has", "sails over the lighthouse")
		} else {
			want, no = append(want, "at that mood's own energy"), append(no, "sails over the lighthouse")
		}
		told(t, theme, ask[0].Content, want, no)
		if !strings.Contains(ask[1].Content, calmCaption) {
			t.Errorf("%s: the writer isn't shown the picture's caption: %s", theme, ask[1].Content)
		}
	}
}

// Whatever a clip's writer is asked for, it is told what the Library says of the model and the LoRAs the clip runs on.
func TestAnimateTellsOfTheModelAndItsLoRAs(t *testing.T) {
	t.Parallel()
	for name, in := range map[string]AnimateInput{"a template": {Theme: "animate:living"}, "their words": {Instruction: "He ties off the last knot"}} {
		s, a, item, asked := openStudio(t, `{"prompt":"The sailor draws the twine through the net as gulls lift off the pier."}`)
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,version,uncensored) VALUES (0,'models',?,'Clips','Steady hands and rope work','{}',1,0)
				ON CONFLICT DO UPDATE SET description=excluded.description`, radiancefake.VideoModel)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		in.IDs, in.Model, in.GenerationModel, in.Seconds = []int64{item.ID}, "cloud/talker", radiancefake.VideoModel, 5
		in.LoRAs = []provenance.LoRA{{Name: "netting", Strength: .8}}
		if res, err := s.Animate(t.Context(), a, in, false); err != nil || res.Prompts[0].Error != "" {
			t.Fatalf("%s: %+v %v", name, res, err)
		}
		told(t, name, (*asked)[len(*asked)-1][0].Content, []string{"Steady hands and rope work", "Knotted rope textures", "kn0t"}, nil)
	}
}

// A moodboard's prompt is written for the LoRAs it comes with.
func TestAMoodboardsWriterIsToldOfItsLoRAs(t *testing.T) {
	t.Parallel()
	s, a, _, asked := openStudio(t, `{"name":"Nets","brief":"Work on a pier","look":"soft, gray","prompt":"A pier in fog"}`)
	s.Assistant = &choosing.Assistant{Model: "cloud/talker", CloudChat: func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
		reply, err := s.Cloud.Converse(ctx, model, messages, nil, nil)
		return reply.Content, err
	}}
	board := moodboard{Model: radiancefake.ImageModel, LoRAs: []LoraPick{{Name: "netting", Strength: .8}}}
	if err := s.boardLook(t.Context(), a, nil, nil, &board); err != nil {
		t.Fatal(err)
	}
	told(t, "moodboard", (*asked)[0][0].Content, []string{"Knotted rope textures", "kn0t"}, nil)
}

func TestOpenChangeTemplatesRewriteFromThePicture(t *testing.T) {
	t.Parallel()
	for template, fresh := range map[string]bool{"change:best-fit": false, "change:surprise-me": true} {
		for _, mode := range []rewriting.Action{rewriting.ActionEdit, rewriting.ActionRecreate} {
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
			if mode == rewriting.ActionRecreate {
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
			own, err := templates.Find(t.Context(), nil, a, "change", template)
			if err != nil || !strings.HasSuffix(ask[1].Content, own.Instruction) {
				t.Errorf("%s: directed with %q: %v", name, ask[1].Content, err)
			}
		}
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
			told(t, level, text, []string{"House guide: name the lens first."}, []string{"Choices drawn", "a smudge"})
			if first != "" && text != first {
				t.Errorf("%s: two writes of one prompt were told different things", level)
			}
			first = text
		}
	}
}
