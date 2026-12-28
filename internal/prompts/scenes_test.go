package prompts

import (
	"math/rand/v2"
	"strings"
	"testing"
)

// A hundred pictures drawn a few at a time, each remembered by its prompt, take a hundred places,
// even with a long history behind them, and never one that is avoided.
func TestScenesKeepMoving(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	var recent []string
	places := map[string]bool{}
	for range 25 {
		for _, s := range Scenes(rng, 4, recent, func(v string) bool { return strings.Contains(v, "kitchen") }) {
			if s.Place == "" || s.Activity == "" || strings.Contains(s.Place, "kitchen") {
				t.Fatalf("scene %+v", s)
			}
			places[s.Place] = true
			recent = append(recent, "A woman "+s.Activity+" in "+s.Place+", soft light.")
		}
	}
	if len(places) != 100 {
		t.Fatalf("%d distinct places in 100 pictures", len(places))
	}
	seen := map[string]bool{}
	for _, g := range append(sceneGroups, sceneGroup{activities: anywhere}) {
		for _, v := range append(g.places, g.activities...) {
			if seen[v] || v == "" {
				t.Errorf("the pool lists %q twice or empty", v)
			}
			seen[v] = true
		}
	}
	for word, scene := range map[string]bool{"kitchen": true, "dancing": true, "beaches": true, "painting": false, "freckles": false, "film grain": false} {
		if NamesScene(word) != scene {
			t.Errorf("NamesScene(%q) = %v", word, !scene)
		}
	}
	for text, place := range map[string]bool{"Portraits in a remote lighthouse": true, "People resting on quiet beaches.": true, "A woman in a red dress at the beach": true,
		"Dancers in red, shot in soft window light": false, "Portraits in spring colors": false, "Working harbors": false} {
		if NamesPlace(text) != place {
			t.Errorf("NamesPlace(%q) = %v", text, !place)
		}
	}
}
