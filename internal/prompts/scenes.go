package prompts

import (
	"cmp"
	_ "embed"
	"maps"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
)

// scenesText is the pool of places and activities: a heading for each group, with the plain words
// that name its kind of place where its activities suit any such place, its places on the next line,
// then its activities, each list parted by semicolons. The first group's activities suit any place.
// Every entry suits adults alone.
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
	anywhere []string
	// placeKinds are the groups by the words that name their kind of place.
	placeKinds  = map[string]sceneGroup{}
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
		group := sceneGroup{list(lines[1]), activities}
		groups = append(groups, group)
		if _, words, named := strings.Cut(lines[0], ": "); named {
			for _, word := range strings.Split(words, ", ") {
				placeKinds[word], placeKinds[word+"s"], placeKinds[word+"es"] = group, group, group
			}
		}
	}
	return groups
}

// undrawn are words for places the pool leaves out, as pictures kept coming back to them unasked. A
// request can still name one.
var undrawn = []string{"bakery", "courtroom", "darkroom", "factory", "florist", "forge", "foundry", "garage", "kiln", "laundromat",
	"laundry", "mill", "pawnshop", "sawmill", "shipyard", "skyscraper", "townhouse", "warehouse", "workshop"}

// readPlaceWords are the words that name a place: undrawn, and the last of each of the pool's places,
// with their plurals.
func readPlaceWords() map[string]bool {
	out := map[string]bool{"bakeries": true, "factories": true, "foundries": true, "laundries": true}
	for _, word := range undrawn {
		out[word], out[word+"s"] = true, true
	}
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
	_, named := placeNamed(text)
	return named
}

// placeNamed is the group of the place a description names, empty where its word doesn't say which
// kind of place it is, and whether it names one (NamesPlace).
func placeNamed(text string) (group sceneGroup, named bool) {
	left := 0
	for _, word := range strings.Fields(strings.ToLower(text)) {
		bare := strings.Trim(word, ".,;:!?()\"'")
		kind, known := placeKinds[bare]
		if left > 0 && (known || placeWords[bare] && !notPlaces[bare]) {
			return kind, true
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
	return sceneGroup{}, false
}

// anyone matches the plain words for people, which leave open where they are and what they do. Words
// that say more, such as "chef", ask for a place of their own, and ones that may name a child are left
// out, as the pool is for adults.
var anyone = regexp.MustCompile(`(?i)\b(?:adults?|blondes?|brunettes?|couples?|friends?|gentlem[ae]n|guys?|lad(?:y|ies)|m[ae]n|models?|people|persons?|portraits?|redheads?|selfies?|some(?:body|one)|strangers?|wom[ae]n)\b`)

// coupleOf is a number rather than two people.
var coupleOf = regexp.MustCompile(`(?i)\bcouple of\b`)

// asker is the person asking rather than anyone to show, as in "a football match, as the person asks".
var asker = regexp.MustCompile(`(?i)\bthe person(?: (?:has )?(?:asks|asked|requests|requested|wants|wanted)|['’]s (?:own )?(?:request|words))\b`)

// NamesAnyone reports whether a request is for people in general, whom the pool's places and activities
// suit, rather than an animal, a thing, an event or a trade.
func NamesAnyone(text string) bool {
	return anyone.MatchString(asker.ReplaceAllString(coupleOf.ReplaceAllString(text, ""), ""))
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
	return scenesOf(rng, sceneGroups, n, recent, avoid)
}

// scenesOf draws Scenes from some groups, whose activities mix with those that suit any place. A
// group without places gives a scene without one.
func scenesOf(rng *rand.Rand, groups []sceneGroup, n int, recent []string, avoid func(string) bool) []Scene {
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
			order = rng.Perm(len(groups))
		}
		g := groups[order[0]]
		order = order[1:]
		return g
	}
	out := make([]Scene, n)
	for i := range out {
		var group sceneGroup
		for try := 0; out[i].Place == "" && try < 2*len(groups); try++ {
			group = next()
			out[i].Place = pick(group.places, try >= len(groups))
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

// Hint is how a writer takes a drawn place, activity or light.
const Hint = `A drawn place, activity or light is only a hint: use it only where what is asked for would really happen there and so, in life or in the world the request imagines, and otherwise name one where it would. Choose an unusual setting only where the person asks for one.`

// An Open is what is drawn for one picture of a request that leaves its scene open.
type Open struct {
	// Suggested are the places, activities and lights to choose from, without any the request names
	// or that nothing says would suit it.
	Suggested string
	// Look is its lights and a value of each axis, for a writer given what the picture shows, and
	// Choices the whole line for one that isn't.
	Look, Choices string
}

// exclusion matches the words that rule something out.
var exclusion = regexp.MustCompile(`(?i)\b(?:avoid|do not|don['’]t|except|exclud(?:e|ing)|instead of|never|no|not|rather than|without)\b`)

// withoutExclusions is a text without its clauses that rule something out, as "never in a kitchen"
// sets nothing in one.
func withoutExclusions(text string) string {
	clauses := strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune(".,;:!?\n", r) })
	return strings.Join(slices.DeleteFunc(clauses, exclusion.MatchString), ", ")
}

// settledLooks match the words that settle an axis, by its name, even by ruling out one of its values.
// They leave out the axis's own name, which a request to vary it has too.
var settledLooks = map[string]*regexp.Regexp{
	Media.Name:        regexp.MustCompile(`(?i)\b(?:3-?d|\d+ ?mm|analog(?:ue)?|anim(?:e|ated|ation)|cartoon(?:s|y|ish)?|cgi|cinematic|collages?|comics?|digital art|drawings?|dslr|film (?:grain|stills?)|illustrat(?:ed|ions?|ive)|lifelike|line art|linocuts?|live[- ]action|manga|(?:oil|acrylic) paint|painted|painterly|paintings?|photo(?:s|graph\w*|real\w*)?|pixel art|polaroids?|realis(?:m|tic)|renders?|rendered|selfies?|shot on|sketch(?:es)?|snapshots?|watercolou?rs?|woodcuts?)\b`),
	Palettes.Name:     regexp.MustCompile(`(?i)\b(?:black[- ]and[- ]white|b&w|monochrom(?:e|atic)|muted|pastels?|sepia|(?:saturated|vivid|vibrant|bright|natural|neutral|warm|cool|earthy?) (?:colou?rs?|tones?))\b`),
	Lighting.Name:     regexp.MustCompile(`(?i)\b(?:(?:blue|golden)[- ]hour|candle-?li(?:ght|t)|daylight|firelight|moonli(?:ght|t)|neon|overcast|sunli(?:ght|t)|(?:at|by) (?:dawn|dusk|night|noon|sunrise|sunset|twilight)|(?:ambient|bright|dim|hard|low|natural|soft|studio|warm|window) light(?:ing)?)\b`),
	Compositions.Name: regexp.MustCompile(`(?i)\b(?:close-?ups?|close up|full[- ](?:body|length)|(?:high|low) angle|(?:medium|wide) (?:shots?|views?)|overhead|from (?:above|behind|below)|silhouettes?)\b`),
}

// openAxes are the axes a text leaves open, so none draws against a look it settles.
func openAxes(text string, axes []Axis) []Axis {
	return slices.DeleteFunc(slices.Clone(axes), func(axis Axis) bool {
		settled := settledLooks[axis.Name]
		return settled != nil && settled.MatchString(text)
	})
}

// OpenCues are the choices for each of n pictures of request, each for a writer of its own:
// places, activities and lights to choose from, no two pictures offered the same while any are left,
// and a value of each axis. Places and activities are drawn as Scenes draws them, and only where they
// suit the request, as a writer shown any other uses it however it is told not to: all of them for
// people (as the request says, or people does) it says nothing more of, the activities of a place it
// names for people there, and otherwise none, so the writer names what suits it. standing is what holds
// for every request, whose place, activity and look aren't open either. It never makes a request one
// for people, as "adults only" stands beside a request for dogs too.
func OpenCues(rng *rand.Rand, request, standing string, people bool, n int, recent []string, avoid func(string) bool, axes ...Axis) []Open {
	wanted := withoutExclusions(standing)
	group, placed := placeNamed(request)
	if !placed {
		group, placed = placeNamed(wanted)
	}
	active := NamesActivity(request) || NamesActivity(wanted)
	var scenes []Scene
	switch {
	case active || !people && !NamesAnyone(request):
		scenes = make([]Scene, n*offeredChoices)
	case placed:
		scenes = scenesOf(rng, []sceneGroup{{activities: group.activities}}, n*offeredChoices, recent, avoid)
	default:
		scenes = Scenes(rng, n*offeredChoices, recent, avoid)
	}
	look := request + "\n" + standing
	lights, rest := make([]string, n*offeredLights), Cues(rng, n, openAxes(look, axes)...)
	if open := openAxes(look, []Axis{Lighting}); len(open) > 0 {
		lights = Cues(rng, len(lights), open...)
	}
	either := func(name string, values []string) string {
		if values = slices.DeleteFunc(values, func(v string) bool { return v == "" }); len(values) == 0 {
			return ""
		}
		return name + ": " + strings.Join(values, ", or ")
	}
	join := func(parts ...string) string {
		return strings.Join(slices.DeleteFunc(parts, func(p string) bool { return p == "" }), "; ")
	}
	// What the writer names itself where nothing is offered.
	ownPlace, ownActivity := "place: a particular one where what is asked for really happens", "activity: one particular moment of what is asked for"
	if placed {
		ownPlace = "place: one particular spot in the place asked for"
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
		out[i] = Open{Suggested: join(place, activity, lit), Look: join(lit, rest[i]),
			Choices: join(cmp.Or(place, ownPlace), cmp.Or(activity, ownActivity), lit, rest[i])}
	}
	return out
}
