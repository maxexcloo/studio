package writer

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/characters"
)

func TestProjectIdeasShowItsCharacters(t *testing.T) {
	t.Parallel()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"At the tiller, a tall sailor with a grey braid laughs into the spray.","characters":["mara"]}`)
	s := New(&core.Service{Services: services})
	mara := characters.Character{ID: 7, Name: "Mara", Appearance: "a tall sailor with a grey braid"}
	w := Writing{Template: "a reef", Kind: "image", Model: "m", Project: &wire.Project{Name: "Reef", Brief: wire.Brief{Description: "a moonlit reef"}},
		Characters: []characters.Character{mara, {ID: 8, Name: "Ines", Appearance: "a potter"}}, Avoided: []string{"braid"},
		// Sharing a character's looks with an earlier idea repeats nothing.
		Recent: []string{"A tall sailor with a grey braid mends a net on the quay."}}
	c := wire.Card{Prompt: w.Template, Inputs: json.RawMessage(`{}`)}
	if err := s.WriteIdea(t.Context(), a, &c, w); err != nil {
		t.Fatal("the idea should be written")
	}
	for _, want := range []string{"Mara: a tall sailor with a grey braid", "Ines: a potter"} {
		if !strings.Contains((*sent)[0], want) {
			t.Errorf("the writer should be given %q: %s", want, (*sent)[0])
		}
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if !slices.Equal(in.Characters, []int64{7}) || len(*sent) != 1 {
		t.Fatalf("the card should keep who it shows: %v after %d calls", in.Characters, len(*sent))
	}
	w.Project, w.Characters = nil, nil
	if strings.Contains(w.Fresh(a, "").Messages("")[1].Content, `"characters"`) {
		t.Error("an idea without a cast should be asked for no characters")
	}
}
