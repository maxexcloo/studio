package assistant

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A writer is told only what is known of the run: that a clip opens on a picture where its item or job shows
// one, that it comes from words alone where a job was given nothing else, and otherwise that it is a clip.
func TestAWriterIsToldOnlyWhatIsKnownOfItsRun(t *testing.T) {
	t.Parallel()
	const lead = "This prompt is for "
	s, a, asked := compiling(t, []string{"It rains.", "It snows."}, func(idea string) string { return "A fox. " + idea })
	served, _ := partsService(t)
	s.Radiance = served.Radiance
	a.Access.AllModels = true
	a.Access.Features["promptAssistant"] = true
	if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "guides", ID: radiancefake.VideoModel, Name: "Clips", Data: []byte(`{"instruction":"Write beats."}`)}}); err != nil {
		t.Fatal(err)
	}
	clip := func(name string, roles ...string) int64 {
		item := items.Media{AccountID: a.ID, Kind: "video", MIME: "video/mp4", Width: 8, Height: 8, Path: name + ".mp4", Prompt: "A fox crosses a bridge.", Model: radiancefake.VideoModel}
		for i, role := range roles {
			item.Settings.References = append(item.Settings.References, provenance.Reference{ID: int64(i + 1), Role: role})
		}
		if _, err := s.Store.Items.IngestMedia(t.Context(), name, &item); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	animated, framed, plain := clip("animated", "start"), clip("framed", "start", "end"), clip("plain")
	const opens, any, words = "a clip that opens on a picture:", "a clip:", "a clip from words alone:"
	for name, c := range map[string]struct {
		in   Input
		want string
	}{
		"change an animated clip":     {Input{Action: "ask-change", Mode: rewriting.ActionRecreate, MediaID: animated, Change: "at night"}, opens},
		"change one that ends on one": {Input{Action: "ask-change", Mode: rewriting.ActionRecreate, MediaID: framed, Change: "at night"}, "a clip that opens on one picture and ends on another:"},
		"change a clip without one":   {Input{Action: "ask-change", Mode: rewriting.ActionRecreate, MediaID: plain, Change: "at night"}, any},
		"animate":                     {Input{Action: "ask-change", Mode: rewriting.ActionAnimate, Change: "it runs"}, opens},
		"vary an animated clip":       {Input{Action: "vary", MediaID: animated, Variants: 2}, opens},
		"vary a clip without one":     {Input{Action: "vary", MediaID: plain, Variants: 2}, any},
		"vary a draft's own item":     {Input{Action: "vary", SourceID: animated, Variants: 2}, opens},
		"vary an edit of a clip":      {Input{Action: "vary", Mode: rewriting.ActionEdit, MediaID: animated, Variants: 2}, ""},
		"enhance a draft":             {Input{Action: "rewrite", TemplateID: "improve:enhance"}, any},
		"enhance a job of words":      {Input{Action: "rewrite", TemplateID: "improve:enhance", roles: []string{}}, words},
		"enhance an animate job":      {Input{Action: "rewrite", TemplateID: "improve:enhance", ReferenceIDs: []int64{1}, roles: []string{"start"}}, opens},
		"enhance one with others":     {Input{Action: "rewrite", TemplateID: "improve:enhance", ReferenceIDs: []int64{1}, roles: []string{"reference"}}, ""},
	} {
		before := len(asked())
		c.in.Model, c.in.GenerationModel, c.in.Prompt = "cloud/talker", radiancefake.VideoModel, "A fox crosses a bridge."
		_, _ = s.Assist(t.Context(), a, c.in)
		guided := 0
		for _, messages := range asked()[before:] {
			system := messages[0].Content
			if !strings.Contains(system, "Write beats.") {
				continue
			}
			guided++
			if _, told, ok := strings.Cut(system, lead); ok != (c.want != "") || !strings.HasPrefix(told, c.want) {
				t.Errorf("%s: told it is for %.60q, want %q", name, told, c.want)
			}
		}
		if guided == 0 {
			t.Errorf("%s: no writer was given the guide", name)
		}
	}
}
