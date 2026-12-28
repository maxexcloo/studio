package prompts

import (
	_ "embed"
	"maps"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
)

// scenesText is the pool of places and activities: a heading for each group, its places on the
// next line, then its activities, each list parted by semicolons. The first group's activities suit
// any place. Every entry suits adults alone.
//
//go:embed scenes.txt
var scenesText string

// A Scene is one picture's place and activity, drawn in code so the writer doesn't settle on its
// favourites.
type Scene struct{ Place, Activity string }

// Cue is the scene as a line of drawn choices.
func (s Scene) Cue() string { return "place: " + s.Place + "; activity: " + s.Activity }

type sceneGroup struct{ places, activities []string }

var (
	// anywhere are the activities that suit any place.
	anywhere    []string
	sceneGroups = readScenes()
	placeWords  = readPlaceWords()
	sceneWords  = readSceneWords()
)

func readScenes() []sceneGroup {
	var groups []sceneGroup
	list := func(line string) []string { return strings.Split(line, "; ") }
	for i, section := range strings.Split(strings.TrimPrefix(scenesText, "# "), "\n# ") {
		lines := strings.Split(strings.TrimSpace(section), "\n")
		var activities []string
		for _, line := range lines[2:] {
			activities = append(activities, list(line)...)
		}
		if i == 0 {
			anywhere = activities
			continue
		}
		groups = append(groups, sceneGroup{list(lines[1]), activities})
	}
	return groups
}

// readPlaceWords are the words that name the pool's places: each place's last word and its plural.
func readPlaceWords() map[string]bool {
	out := map[string]bool{}
	for _, g := range sceneGroups {
		for _, place := range g.places {
			// "a harbor at low tide" is a harbor.
			place, _, _ = strings.Cut(place, " at ")
			place, _, _ = strings.Cut(place, " in ")
			place, _, _ = strings.Cut(place, " of ")
			place, _, _ = strings.Cut(place, " with ")
			words := strings.Fields(strings.ToLower(place))
			last := words[len(words)-1]
			out[last], out[last+"s"], out[last+"es"] = true, true, true
		}
	}
	return out
}

// readSceneWords are the words that name the pool's places and activities: its place words, and each
// activity's first.
func readSceneWords() map[string]bool {
	out := maps.Clone(placeWords)
	activities := slices.Clone(anywhere)
	for _, g := range sceneGroups {
		activities = append(activities, g.activities...)
	}
	for _, activity := range activities {
		out[strings.Fields(activity)[0]] = true
	}
	return out
}

// media are activities that also name a medium, which stays a matter of style.
var media = map[string]bool{"drawing": true, "painting": true, "sketching": true}

// NamesScene reports whether a word or short tag names a place or an activity rather than a style,
// a look or a person.
func NamesScene(text string) bool {
	words := strings.Fields(strings.ToLower(text))
	return len(words) > 0 && !media[words[0]] && (sceneWords[words[len(words)-1]] || sceneWords[words[0]] && strings.HasSuffix(words[0], "ing"))
}

// notPlaces are place words that more often name a season, a light or a look.
var notPlaces = map[string]bool{"center": true, "flat": true, "spring": true, "window": true, "windows": true}

// NamesPlace reports whether a description sets what it describes somewhere of the pool's kinds: a
// place word within a few words of an "in" or the like, before any punctuation.
func NamesPlace(text string) bool {
	left := 0
	for _, word := range strings.Fields(strings.ToLower(text)) {
		bare := strings.Trim(word, ".,;:!?()\"'")
		if left > 0 && placeWords[bare] && !notPlaces[bare] {
			return true
		}
		switch {
		case slices.Contains([]string{"in", "inside", "at", "on", "aboard", "around", "through", "along", "across"}, bare):
			left = 5
		case strings.ContainsAny(word, ".,;:!?"):
			left = 0
		default:
			left--
		}
	}
	return false
}

// atActivity matches a kind of activity named by "at" rather than by a verb.
var atActivity = regexp.MustCompile(`(?i)\bat (?:play|prayer|rest|war|work)\b`)

// notActivities are words in -ing that more often name a thing, a look or how a request is put.
var notActivities = map[string]bool{
	"according": true, "amazing": true, "anything": true, "being": true, "building": true, "ceiling": true, "charming": true,
	"clothing": true, "differing": true, "drawing": true, "during": true, "earring": true, "evening": true, "everything": true,
	"excluding": true, "featuring": true, "flowing": true, "glowing": true, "having": true, "including": true, "interesting": true,
	"keeping": true, "leaving": true, "lighting": true, "lightning": true, "living": true, "looking": true, "matching": true,
	"morning": true, "nothing": true, "painting": true, "setting": true, "showing": true, "smiling": true, "something": true,
	"striking": true, "stunning": true, "surrounding": true, "using": true, "varying": true, "wearing": true, "wedding": true,
}

// NamesActivity reports whether a request says what its subject does, even broadly ("at work",
// "cooking"). It misses one named by a noun alone, such as "a football match".
func NamesActivity(text string) bool {
	return atActivity.MatchString(text) || slices.ContainsFunc(strings.Fields(strings.ToLower(text)), func(word string) bool {
		word = strings.Trim(word, ".,;:!?()\"'")
		stem, ing := strings.CutSuffix(word, "ing")
		// "string" and "king" have no verb before their ending.
		return ing && strings.ContainsAny(stem, "aeiouy") && !notActivities[word]
	})
}

// Scenes draws a place and an activity for each of n pictures: a group first, so no kind of place
// leads, then a place and an activity in it that none of recent shows, a different one each while
// any are left. It leaves out what avoid names.
func Scenes(rng *rand.Rand, n int, recent []string, avoid func(string) bool) []Scene {
	seen := make([]map[string]bool, len(recent))
	for i, prompt := range recent {
		seen[i] = contentWords(prompt)
	}
	used := map[string]bool{}
	fresh := func(value string) bool {
		if used[value] {
			return false
		}
		words := contentWords(value)
		return !slices.ContainsFunc(seen, func(prompt map[string]bool) bool {
			for word := range words {
				if !prompt[word] {
					return false
				}
			}
			return true
		})
	}
	// pick is a value of a list, a fresh one where it has any, or "" where avoid names them all.
	pick := func(values []string, stale bool) string {
		allowed := slices.DeleteFunc(slices.Clone(values), func(v string) bool { return avoid != nil && avoid(v) || !stale && !fresh(v) })
		if len(allowed) == 0 {
			return ""
		}
		return allowed[rng.IntN(len(allowed))]
	}
	var order []int
	next := func() sceneGroup {
		if len(order) == 0 {
			order = rng.Perm(len(sceneGroups))
		}
		g := sceneGroups[order[0]]
		order = order[1:]
		return g
	}
	out := make([]Scene, n)
	for i := range out {
		var group sceneGroup
		for try := 0; out[i].Place == "" && try < 2*len(sceneGroups); try++ {
			group = next()
			out[i].Place = pick(group.places, try >= len(sceneGroups))
		}
		used[out[i].Place] = true
		// Half the activities belong to the place and half would suit any.
		lists := [][]string{group.activities, anywhere}
		if rng.IntN(2) == 0 {
			slices.Reverse(lists)
		}
		for try := 0; out[i].Activity == "" && try < 4; try++ {
			out[i].Activity = pick(lists[try%2], try >= 2)
		}
		used[out[i].Activity] = true
	}
	return out
}

// SceneCues are a line of drawn choices for each scene: its place and activity, and a
// value of each axis.
func SceneCues(rng *rand.Rand, scenes []Scene, axes ...Axis) []string {
	lines := Cues(rng, len(scenes), axes...)
	for i, scene := range scenes {
		lines[i] = strings.TrimSuffix(scene.Cue()+"; "+lines[i], "; ")
	}
	return lines
}

// offeredChoices is how many places and activities each picture's writer chooses from, and
// offeredLights how many lights, so one that doesn't fit the request is never the only one.
const (
	offeredChoices = 3
	offeredLights  = 2
)

// An Open is what is drawn for one picture of a request that leaves its scene open.
type Open struct {
	// Suggested are the places, activities and lights to choose from, without any the request names.
	Suggested string
	// Look is its lights and a value of each axis, for a writer given what the picture shows, and
	// Choices the whole line for one that isn't.
	Look, Choices string
}

// OpenCues are the choices for each of n pictures of request, each for a writer of its own:
// places, activities and lights to choose from, no two pictures offered the same while any are left,
// and a value of each axis. draw gives the scenes they come from. A place or activity the request
// names itself is never drawn, as a writer shown another uses it however it is told not to.
func OpenCues(rng *rand.Rand, request string, n int, draw func(n int) ([]Scene, error), axes ...Axis) ([]Open, error) {
	scenes, err := draw(n * offeredChoices)
	if err != nil {
		return nil, err
	}
	lights, rest := Cues(rng, n*offeredLights, Lighting), Cues(rng, n, axes...)
	placed, active := NamesPlace(request), NamesActivity(request)
	either := func(name string, values []string) string {
		if values = slices.DeleteFunc(values, func(v string) bool { return v == "" }); len(values) == 0 {
			return ""
		}
		return name + ": " + strings.Join(values, ", or ")
	}
	join := func(parts ...string) string {
		return strings.Join(slices.DeleteFunc(parts, func(p string) bool { return p == "" }), "; ")
	}
	out := make([]Open, n)
	for i := range out {
		var places, activities, light []string
		for _, scene := range scenes[i*offeredChoices : (i+1)*offeredChoices] {
			places, activities = append(places, scene.Place), append(activities, scene.Activity)
		}
		for _, cue := range lights[i*offeredLights : (i+1)*offeredLights] {
			light = append(light, strings.TrimPrefix(cue, Lighting.Name+": "))
		}
		place, activity, lit := either("place", places), either("activity", activities), either(Lighting.Name, light)
		ownPlace, ownActivity := place, activity
		if placed {
			place, ownPlace = "", "place: one particular spot in the place asked for"
		}
		if active {
			activity, ownActivity = "", "activity: one particular moment of the activity asked for"
		}
		out[i] = Open{Suggested: join(place, activity, lit), Look: join(lit, rest[i]), Choices: join(ownPlace, ownActivity, lit, rest[i])}
	}
	return out, nil
}
