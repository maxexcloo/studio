package suggesting_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A change is never one the model says the picture already shows, while a clip may go on with what it shows.
func TestAChangeIsNotWhatThePictureShows(t *testing.T) {
	t.Parallel()
	approaches := []suggesting.Approach{{Name: "Dusk", Is: "Late light."}, {Name: "Rain", Is: "A downpour."}, {Name: "Snow", Is: "Fresh snow."}}
	const again = "The picture already shows"
	for name, c := range map[string]struct {
		motion  bool
		replies []string
		want    string
		asks    int
	}{
		"nothing shown":                {false, []string{`{"shown":[],"choice":"Dusk"}`}, "Dusk", 1},
		"another shown":                {false, []string{`{"shown":["Dusk"],"choice":"Snow"}`}, "Snow", 1},
		"refused then changed":         {false, []string{`{"shown":["dusk: Late light."],"choice":"Dusk"}`, `{"shown":["Dusk"],"choice":"Snow"}`}, "Snow", 2},
		"refused twice":                {false, []string{`{"shown":["Dusk"],"choice":"Dusk"}`, `{"shown":["Dusk"],"choice":"Dusk"}`}, "Rain", 2},
		"refused, then not named":      {false, []string{`{"shown":["Dusk"],"choice":"Dusk"}`, `{"shown":[],"choice":"Dusk"}`}, "Rain", 2},
		"refused, then another shown":  {false, []string{`{"shown":["Dusk"],"choice":"Dusk"}`, `{"shown":["Rain"],"choice":"Rain"}`}, "Snow", 2},
		"refused, then no name at all": {false, []string{`{"shown":["Dusk"],"choice":"Dusk"}`, `{"choice":"Fog"}`}, "Rain", 2},
		"all shown":                    {false, []string{`{"shown":["Dusk","Rain","Snow"],"choice":"Dusk"}`, `{"shown":["Dusk","Rain","Snow"],"choice":"Rain"}`}, "", 2},
		"no name, twice":               {false, []string{`{"shown":["Dusk"],"choice":"Fog"}`, `{"shown":["Dusk"],"choice":"Fog"}`}, "", 2},
		"motion":                       {true, []string{`{"shown":["Dusk"],"choice":"Dusk"}`}, "Dusk", 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			asks := 0
			picked, err := suggesting.Choose(t.Context(), "Choose.", approaches, !c.motion, "A pier at dusk", nil, func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
				if strings.Contains(messages[0].Content, "shown") == c.motion {
					t.Errorf("asked:\n%s", messages[0].Content)
				}
				if asks++; asks == 2 && c.want != "" && !strings.Contains(messages[len(messages)-1].Content, again) {
					t.Errorf("asked again with %q", messages[len(messages)-1].Content)
				}
				return c.replies[asks-1], nil
			})
			switch {
			case asks != c.asks:
				t.Errorf("asked %d times, want %d", asks, c.asks)
			case c.want == "" && !errors.Is(err, asking.ErrUnusable):
				t.Errorf("picked %d, %v; want none", picked, err)
			case c.want != "" && (err != nil || approaches[picked].Name != c.want):
				t.Errorf("picked %d, %v; want %s", picked, err, c.want)
			}
		})
	}
}
