package capability

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// sizingCase is a size the server and the composer must both make. Op is fit (an aspect at about
// Pixels), draft (in an aspect, else the model's own shape), least (a size held to the model's fewest
// pixels) or custom (a typed size, snapped to the model's multiple and held to its limits).
type sizingCase struct {
	Op     string `json:"op"`
	Caps   Set    `json:"caps"`
	Aspect string `json:"aspect"`
	Pixels int    `json:"pixels"`
	Size   string `json:"size"`
	Want   string `json:"want"`
}

func (c sizingCase) made() string {
	ratio, _ := Ratio(c.Aspect)
	switch c.Op {
	case "fit":
		return c.Caps.Fit(ratio, c.Pixels)
	case "draft":
		return c.Caps.Draft(ratio)
	case "least":
		return c.Caps.Lifted(c.Size)
	case "custom":
		m := float64(c.Caps.multiple())
		snap := func(side int) int { return int(math.Round(float64(side)/m) * m) }
		w, h := radiance.Size(c.Size)
		return c.Caps.Fitted(snap(w), snap(h))
	}
	return "unknown op " + c.Op
}

// The composer sizes a picture as the server does: profile.test.ts reads the same cases.
func TestSizingMatchesTheComposers(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("testdata/sizing_golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []sizingCase
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("%d cases: %v", len(cases), err)
	}
	for i, c := range cases {
		t.Run(fmt.Sprintf("%d %s %s%s", i, c.Op, c.Aspect, c.Size), func(t *testing.T) {
			got := c.made()
			if got != c.Want {
				t.Errorf("%+v made %s", c, got)
			}
			w, h := radiance.Size(got)
			if most := c.Caps.MaxPixels; c.Op != "least" && most > 0 && w*h > most {
				t.Errorf("%s is over the %d pixels the model makes", got, most)
			}
		})
	}
}
