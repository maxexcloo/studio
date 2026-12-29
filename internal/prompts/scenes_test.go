package prompts

import (
	"math/rand/v2"
	"regexp"
	"slices"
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
	for text, place := range map[string]bool{"Portraits in a remote lighthouse": true, "People resting on quiet beaches.": true, "A woman in a red dress at the beach": true, "A fox in the desert": true, "People in a factory": true, "Two men in a garage": true,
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

// Plain words for people leave the scene open; animals, events, trades and the person asking don't.
func TestNamesAnyone(t *testing.T) {
	for text, people := range map[string]bool{"A portrait": true, "Six Women in red.": true, "Someone": true, "A couple": true, "A couple of friends": true,
		"A couple of dogs": false, "Six dogs": false, "A football match": false, "A chef": false, "A mannequin": false,
		"A football match, as the person asks": false, "Dogs, in the person's own words": false, "What the user wants: dogs": false,
		"A portrait, as the person asks": true, "The person on a beach": true} {
		if NamesAnyone(text) != people {
			t.Errorf("NamesAnyone(%q) = %v", text, !people)
		}
	}
}

// The words for a kind of place are each one group's, and name a place.
func TestPlaceKinds(t *testing.T) {
	words := 0
	for _, line := range strings.Split(scenesText, "\n") {
		if _, kinds, named := strings.Cut(line, ": "); named && strings.HasPrefix(line, "# ") {
			words += 3 * len(strings.Split(kinds, ", "))
		}
	}
	if words == 0 || len(placeKinds) != words {
		t.Errorf("%d words for kinds of place, want %d", len(placeKinds), words)
	}
	for text, activity := range map[string]string{"A woman on a beach": "collecting shells", "Friends in the park": "feeding ducks", "Someone in a rooftop bar": "climbing a ladder"} {
		if group, named := placeNamed(text); !named || !slices.Contains(group.activities, activity) {
			t.Errorf("placeNamed(%q) = %v, %v", text, group, named)
		}
	}
	// A shop could be any of several kinds.
	if group, named := placeNamed("A man in a coffee shop"); !named || len(group.activities) > 0 {
		t.Errorf("a shop is %v, %v", group, named)
	}
}

// The pool leaves out the trades and chores its pictures kept coming back to.
func TestScenesLeaveOutCliches(t *testing.T) {
	if len(anywhere) == 0 || len(sceneGroups) < 30 {
		t.Fatalf("%d activities for anywhere and %d groups", len(anywhere), len(sceneGroups))
	}
	for _, g := range sceneGroups {
		if len(g.places) != 10 || len(g.activities) != 6 {
			t.Errorf("a group has %d places and %d activities: %q", len(g.places), len(g.activities), g.places)
		}
	}
	cliche := regexp.MustCompile(`(?i)laund|ironing|dry cleaner|potter|cerami|kiln|\bclay\b|mechanic|garage|grease|\btire\b|forge|blacksmith|weld|cobbler|woodwork|clockmaker|violin maker|workshop|factory|foundry`)
	for _, found := range cliche.FindAllString(scenesText, -1) {
		t.Errorf("the pool has %q", found)
	}
}

// What a chat's standing instructions settle isn't drawn against, while what they rule out settles no
// place and "adults" doesn't put people in a request for dogs.
func TestOpenCuesKeepToStandingInstructions(t *testing.T) {
	axes := []Axis{Compositions, Moods, Media, Palettes}
	for name, test := range map[string]struct {
		request, standing string
		has, lacks        []string
	}{
		"nothing settled":   {"Women", "", []string{"place: ", Media.Name, Palettes.Name, Lighting.Name}, []string{"asked for"}},
		"realistic":         {"Women", "Realistic photos only.", []string{"place: ", Palettes.Name}, []string{Media.Name}},
		"no cartoons":       {"Women", "Never cartoons", []string{"place: "}, []string{Media.Name}},
		"in the request":    {"Photographs of women", "", []string{"place: "}, []string{Media.Name}},
		"light and framing": {"Women", "Full-body, soft light, muted", []string{Moods.Name}, []string{Lighting.Name, Compositions.Name, Palettes.Name}},
		"varied look":       {"Women", "Vary the lighting and composition", []string{Lighting.Name, Compositions.Name}, nil},
		"a place":           {"Women", "Always on a beach", []string{"one particular spot in the place asked for"}, nil},
		"a place ruled out": {"Women", "Never in a kitchen", nil, []string{"asked for"}},
		"an activity":       {"Women", "Always dancing", []string{"one particular moment of what is asked for"}, nil},
		"adults, for dogs":  {"Six dogs", "Adults only", []string{"one particular moment of what is asked for"}, nil},
	} {
		for _, cue := range OpenCues(rand.New(rand.NewPCG(1, 2)), test.request, test.standing, false, 4, nil, nil, axes...) {
			for _, want := range test.has {
				if !strings.Contains(cue.Choices, want) {
					t.Errorf("%s: %q lacks %q", name, cue.Choices, want)
				}
			}
			for _, not := range test.lacks {
				if strings.Contains(cue.Choices, not) {
					t.Errorf("%s: %q has %q", name, cue.Choices, not)
				}
			}
		}
	}
}

// Each picture is offered places and activities of its own only where they suit its request, and
// always lights and one framing.
func TestOpenCuesDrawOnlyWhatSuits(t *testing.T) {
	const spot, where, moment = "one particular spot in the place asked for", "a particular one where what is asked for really happens", "one particular moment of what is asked for"
	beach, _ := placeNamed("on a beach")
	for request, want := range map[string]struct {
		people bool
		// place and activity are what the writer is told where none is offered.
		place, activity string
	}{
		"Portraits of sailors": {}, "A person": {}, "Mia in a red coat": {people: true},
		"Portraits on a beach": {place: spot}, "A dog on a beach": {place: spot, activity: moment}, "People cooking in a kitchen": {place: spot, activity: moment},
		"People at work": {place: where, activity: moment}, "Someone cooking": {place: where, activity: moment}, "Friends playing sport": {place: where, activity: moment},
		"Six dogs": {place: where, activity: moment}, "A football match": {place: where, activity: moment},
	} {
		rng := rand.New(rand.NewPCG(1, 2))
		cues := OpenCues(rng, request, "", want.people, 6, nil, nil, Compositions)
		if len(cues) != 6 {
			t.Fatalf("%q: %q", request, cues)
		}
		seen := map[string]bool{}
		for _, cue := range cues {
			// What is suggested or drawn never says what the writer names itself.
			if strings.Contains(cue.Suggested, "asked for") || strings.Contains(cue.Suggested, "place: ") != (want.place == "") ||
				strings.Contains(cue.Suggested, "activity: ") != (want.activity == "") || !strings.HasPrefix(cue.Look, "lighting: ") || !strings.HasSuffix(cue.Choices, cue.Look) {
				t.Errorf("%q: %+v", request, cue)
			}
			parts := strings.Split(cue.Choices, "; ")
			if len(parts) != 4 {
				t.Fatalf("%q: %q", request, cue.Choices)
			}
			for i, part := range []struct {
				name, own string
				options   int
			}{{"place", want.place, 3}, {"activity", want.activity, 3}, {"lighting", "", 2}, {"composition", "", 1}} {
				value, ok := strings.CutPrefix(parts[i], part.name+": ")
				if !ok || part.own != "" && value != part.own {
					t.Errorf("%q: %s in %q", request, part.name, cue.Choices)
				}
				if part.own != "" {
					continue
				}
				options := strings.Split(value, ", or ")
				if len(options) != part.options {
					t.Errorf("%q: %d options in %q", request, len(options), parts[i])
				}
				for _, option := range options {
					if seen[option] {
						t.Errorf("%q: %q offered twice", request, option)
					}
					seen[option] = true
					if part.name == "activity" && want.place != "" && !slices.Contains(beach.activities, option) && !slices.Contains(anywhere, option) {
						t.Errorf("%q: offered %q, which suits another place", request, option)
					}
				}
			}
		}
	}
}
