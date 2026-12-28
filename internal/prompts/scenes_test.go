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

// A request's own activity counts however broadly it is named, and other words in -ing don't.
func TestNamesActivity(t *testing.T) {
	for text, active := range map[string]bool{"People at work": true, "Someone cooking.": true, "Friends playing sport": true, "A man flying a kite": true, "People At Rest, in color": true,
		"A fox in a watercolor wood": false, "A king with a ring on a string": false, "A smiling woman wearing green in the morning": false, "A workshop full of clocks": false} {
		if NamesActivity(text) != active {
			t.Errorf("NamesActivity(%q) = %v", text, !active)
		}
	}
}

// Each picture has places, activities and lights of its own to choose from, but for what its
// request names, and one framing.
func TestOpenCuesDrawOnlyWhatIsOpen(t *testing.T) {
	const spot, moment = "one particular spot in the place asked for", "one particular moment of the activity asked for"
	for request, own := range map[string]struct{ place, activity bool }{
		"Portraits of sailors": {}, "People at work": {activity: true}, "A dog on a beach": {place: true}, "People cooking in a kitchen": {true, true},
	} {
		rng := rand.New(rand.NewPCG(1, 2))
		cues, err := OpenCues(rng, request, 6, func(n int) ([]Scene, error) { return Scenes(rng, n, nil, nil), nil }, Compositions)
		if err != nil || len(cues) != 6 {
			t.Fatalf("%q: %q, %v", request, cues, err)
		}
		seen := map[string]bool{}
		for _, cue := range cues {
			line := cue.Choices
			// What is suggested or drawn never says what the request names itself.
			if strings.Contains(cue.Suggested, "asked for") || strings.Contains(cue.Suggested, "place: ") == own.place ||
				strings.Contains(cue.Suggested, "activity: ") == own.activity || !strings.HasPrefix(cue.Look, "lighting: ") || !strings.HasSuffix(line, cue.Look) {
				t.Errorf("%q: %+v", request, cue)
			}
			parts := strings.Split(line, "; ")
			if len(parts) != 4 {
				t.Fatalf("%q: %q", request, line)
			}
			for i, want := range []struct {
				name, own string
				named     bool
				options   int
			}{{"place", spot, own.place, 3}, {"activity", moment, own.activity, 3}, {"lighting", "", false, 2}, {"composition", "", false, 1}} {
				value, ok := strings.CutPrefix(parts[i], want.name+": ")
				if !ok || (value == want.own) != want.named {
					t.Errorf("%q: %s in %q", request, want.name, line)
				}
				if want.named {
					continue
				}
				options := strings.Split(value, ", or ")
				if len(options) != want.options {
					t.Errorf("%q: %d options in %q", request, len(options), parts[i])
				}
				for _, option := range options {
					if seen[option] {
						t.Errorf("%q: %q offered twice", request, option)
					}
					seen[option] = true
				}
			}
		}
	}
}
