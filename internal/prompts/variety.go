package prompts

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"unicode"
)

// An Axis is one open visual choice Studio draws in code, so the writer doesn't settle on its
// favourites.
type Axis struct {
	Name   string
	Values []string
}

// The axes new prompts draw from. Dream learns how each value keeps, so a value's words stay as
// they are once used.
var (
	Subjects = Axis{"subject", []string{
		"a person at work at their craft", "a group sharing one moment", "an animal in its element", "a child absorbed in play",
		"an elderly person with a lifetime in their hands", "a crowd seen as one shape", "a still life of everyday objects",
		"a building or interior with no one in it", "a vehicle or machine in use", "a landscape shaped by weather",
		"a creature from folklore", "two strangers meeting", "food being made or shared", "a performer mid-performance",
	}}
	Settings = Axis{"setting", []string{
		"a rain-soaked night market", "a sunlit kitchen in the morning", "an empty swimming pool", "a mountain hut in snow",
		"a crowded train carriage", "a greenhouse full of plants", "a desert roadside diner", "a library after hours",
		"a harbor at low tide", "a rooftop garden in the city", "a forest clearing in fog", "a laundromat at midnight",
		"a seaside fairground", "a workshop full of tools", "a flooded street", "a theater backstage",
		"a ferry deck in wind", "a corner store at closing time", "a hotel corridor", "a school gym after class",
		"a bus stop in heavy rain", "a hillside vineyard", "a hair salon", "a bowling alley", "a parking garage rooftop",
		"a narrow bookshop", "a riverside campsite", "a ski lift in bright sun", "a tiled public bathhouse",
		"a flower market at dawn", "a karaoke room", "an airport gate before boarding", "a kitchen garden in summer",
		"a museum hall", "a stairwell with one window", "a pier at dusk", "a tailor's fitting room", "a cliff-top path",
		"a wedding marquee", "a subway platform", "a record store", "a suburban backyard pool", "a hospital waiting room",
		"an orchard at harvest", "a basement music venue", "a frozen lake", "a street food stall", "a sleeper train cabin",
	}}
	// Actions are what the subject is caught doing, so a writer left to itself doesn't stand everyone
	// still looking at the camera.
	// Expressions are a face and a small gesture with it, balanced across neutral, quiet, intense
	// and restrained warm registers.
	Expressions = Axis{"expression", []string{
		"a calm, unsmiling gaze", "a neutral, relaxed face at rest", "a quiet, absorbed look of concentration",
		"a cool, guarded expression", "a tired, heavy-lidded stillness", "a serious, steady look",
		"a slightly parted-lip pause mid-thought", "a distant, unreadable expression", "a tense, watchful look",
		"a composed, poised expression", "a wistful, subdued look", "a candid, caught-off-guard neutrality",
		"a pensive look out of a window", "a determined look, jaw set", "a curious head tilt, eyes narrowed with interest",
		"a relieved exhale, eyes briefly closed", "a sleepy, heavy-lidded look", "a startled look, caught off guard",
		"a dreamy, faraway look, chin resting on a hand", "a thoughtful look, brow lightly knitted", "a confident look, chin slightly raised",
		"a soft, tender look at something held", "a quiet, private half-smile", "a brief amused glance",
		"eyes crinkled in an unforced laugh", "a warm, relaxed expression", "a wry smirk", "a subtle satisfied look",
	}}
	// Gazes are where a person looks, which decides how the picture meets whoever sees it.
	Gazes = Axis{"gaze", []string{
		"looking straight into the camera", "glancing back at the camera over a shoulder", "meeting the camera's eye mid-action",
		"looking at someone just out of frame", "eyes on what their hands are doing", "looking off into the distance",
		"eyes closed", "looking up toward the light",
	}}
	Actions = Axis{"action", []string{
		"tying a shoelace", "laughing at something out of frame", "running to catch something", "carrying more than they can hold",
		"climbing over a railing", "dancing with no one watching", "eating with their hands", "shaking off an umbrella",
		"reaching for a high shelf", "pulling a sweater over their head", "leaning out of a window", "blowing on a hot drink",
		"mid-jump off a low wall", "wringing out wet hair", "counting coins into a palm", "squinting into the sun",
		"asleep where they sat down", "arguing a point with both hands", "fixing something with a tool", "balancing along a curb",
		"waving to someone far away", "wiping a fogged window", "kneeling to look closely at something", "catching a thrown object",
		"spinning so their clothes flare out", "pushing a heavy door open", "yawning and stretching", "hauling a bag onto a shoulder",
		"whispering to someone beside them", "crouching to pet an animal", "writing on a steamed-up mirror", "struggling with a map in the wind",
		"biting into fruit", "walking away, glancing back over a shoulder", "lying flat on the ground looking up", "peeling off a wet jacket",
		"singing along with eyes closed", "shielding a flame with cupped hands", "hopping on one foot to pull on a shoe",
		"bracing against a strong gust", "dozing against a window", "sorting through a box of old things", "stepping over a puddle",
		"losing a hat to the wind", "pouring something carefully", "chasing a rolling object", "stretching up on tiptoe", "shrugging mid-conversation",
	}}
	// Poses are how a body is held, drawn only for accounts with Uncensored Models.
	Poses = Axis{"pose", []string{
		"reclining on one elbow", "stretched out on their front", "kneeling and sitting back on their heels", "arching their back",
		"pressed close against a wall", "lying on their side with a leg bent", "leaning forward over something",
		"twisting to look back over a shoulder", "sprawled across a bed", "sitting with one knee drawn up",
		"pulled up on tiptoe", "standing with their weight on one hip", "bent forward at the waist",
		"sinking back into cushions", "half-turned with their arms drawn behind them", "curled up small",
	}}
	Lighting = Axis{"lighting", []string{
		"golden-hour sunlight", "blue-hour twilight", "neon light at night", "soft overcast daylight",
		"hard midday sun with crisp shadows", "candlelight or firelight", "strong rim light that outlines the subject",
		"direct on-camera flash at night", "dappled light through leaves", "a single bare bulb overhead", "low winter sun through a window",
		"the glow of a screen in a dark room", "fog-diffused streetlights", "fluorescent tubes with a green cast",
		"storm light under dark clouds", "light bouncing up off water",
	}}
	Media = Axis{"lens or medium", []string{
		"a photograph", "a cinematic film still", "a black-and-white photograph", "a fine-art analog photograph with film grain",
		"an oil or acrylic painting", "a watercolor or gouache illustration", "a 3D render", "an anime illustration",
		"a screen-print or risograph poster", "a linocut or woodcut print", "a paper-cut diorama",
		"a needle-felted or clay miniature", "isometric pixel art", "late-1980s hand-drawn cel animation", "a mixed-media collage",
	}}
	Palettes = Axis{"palette", []string{
		"a two-color palette", "muted, faded analog tones", "a saturated complementary color pair", "monochrome with one accent color",
	}}
	Moods = Axis{"mood", []string{
		"quiet and tender", "warm and unguarded", "tense, about to happen", "restrained and still", "melancholy and still",
		"eerie and uncanny", "quietly resolved", "cozy and intimate", "dreamlike", "gritty and urgent",
	}}
	Compositions = Axis{"composition", []string{
		"a wide view that sets the subject in its surroundings", "a close-up", "an overhead view", "a low angle looking up",
		"a silhouette against the light", "an off-center subject with generous negative space", "a medium shot at eye level",
		"a view through a foreground frame, such as a doorway, window or foliage", "a full-length view from across the room or street",
		"a tight crop on the hands and what they hold", "a view from behind, over the subject's shoulder", "a reflection in a mirror, window or puddle",
		"a profile view against a plain background", "a high angle looking down from a balcony or stairs",
		"a subject small in a large space", "a tilted, off-balance frame caught in motion",
	}}
)

// Cues are one line of drawn choices for each of n prompts: each axis gives every prompt a
// different value while any are left.
func Cues(rng *rand.Rand, n int, axes ...Axis) []string {
	orders := make([][]int, len(axes))
	for i, axis := range axes {
		orders[i] = rng.Perm(len(axis.Values))
	}
	out := make([]string, n)
	for i := range n {
		parts := make([]string, len(axes))
		for j, axis := range axes {
			parts[j] = axis.Name + ": " + axis.Values[orders[j][i%len(orders[j])]]
		}
		out[i] = fmt.Sprintf("%d. %s", i+1, strings.Join(parts, "; "))
	}
	return out
}

// Sample is up to n of items drawn at random, in their order, so a long list rotates.
func Sample[T any](rng *rand.Rand, items []T, n int) []T {
	if len(items) <= n {
		return items
	}
	picked := map[int]bool{}
	for _, i := range rng.Perm(len(items))[:n] {
		picked[i] = true
	}
	out := make([]T, 0, n)
	for i, item := range items {
		if picked[i] {
			out = append(out, item)
		}
	}
	return out
}

// examples show the craft of a strong prompt, never subjects to reuse.
var examples = []string{
	"A night-shift baker dusts flour across a steel counter, caught mid-throw as the powder hangs in a shaft of fluorescent light, steam rising from racks of bread behind her, shot on 35mm with deep shadows and a warm-cool palette.",
	"An overhead view of a fisherman's hands untangling a bright orange net on wet gray planks, rain beading on the rope, a gull's shadow crossing the frame, muted tones with one saturated accent.",
	"A watercolor of a crowded tram at dusk, passengers' faces lit by phone screens, the city a blur of violet and amber through fogged windows, loose wet-on-wet washes and crisp ink lines.",
	"A low-angle shot of a boy leaping between two hay bales against a towering storm front, his shirt snapping in the wind, hard late sun lighting him gold against a slate-blue sky.",
	"A paper-cut diorama of a fox reading a newspaper in a tiny cafe, layered card shapes casting soft shadows, warm tungsten light from a matchbox lamp, a teacup steaming beside it.",
	"A cinematic film still of two climbers sharing a thermos on a narrow ledge at blue hour, their breath visible, a valley of lights far below, anamorphic lens flare from a headlamp.",
	"A linocut print of a lighthouse keeper hauling a lamp up spiral stairs, bold carved lines, a two-color palette of ink black and signal red, waves curling at the base like teeth.",
	"A close-up of an old woman threading a needle by a window, her eyes narrowed in concentration, soft overcast light picking out every wrinkle and the silver thimble on her finger.",
	"An isometric pixel-art scene of a rooftop garden party at night, string lights, tiny figures dancing around a barbecue, a cat stealing a sausage at the edge of the roof.",
	"A wide view of a lone cyclist crossing a salt flat at noon, the heat shimmer doubling her reflection, a cloudless sky, the frame almost empty except for her long hard shadow.",
}

// Examples are n of the craft examples drawn at random, as a block for a writer, so each call
// sees different ones.
func Examples(rng *rand.Rand, n int) string {
	picked := Sample(rng, rng.Perm(len(examples)), n)
	lines := make([]string, len(picked))
	for i, j := range picked {
		lines[i] = "- " + examples[j]
	}
	return "Examples of the craft only, never subjects, settings or wording to reuse; the model's guide decides the format:\n" + strings.Join(lines, "\n")
}

// Plan asks a writer to pick distinct concepts before writing their prompts.
func Plan(n int) string {
	return fmt.Sprintf(`First plan: in "plan", name %d concepts in a few words each, every one a different subject, setting and action from the others and from any recent prompts given. Then write a prompt for each concept, in order.`, n)
}

// Overlap is how alike two prompts are, as the Jaccard similarity of their content words other
// than base's, so variations of one prompt compare by what they change.
func Overlap(a, b, base string) float64 {
	skip := contentWords(base)
	x, y := contentWords(a), contentWords(b)
	for w := range skip {
		delete(x, w)
		delete(y, w)
	}
	if base == "" && (len(x) < 6 || len(y) < 6) {
		return 0
	}
	if len(x) == 0 && len(y) == 0 {
		return 1
	}
	shared := 0
	for w := range x {
		if y[w] {
			shared++
		}
	}
	return float64(shared) / float64(len(x)+len(y)-shared)
}

var commonWords = map[string]bool{
	"a": true, "an": true, "the": true, "and": true, "or": true, "in": true, "on": true, "at": true,
	"to": true, "of": true, "with": true, "for": true, "from": true, "by": true, "as": true, "is": true,
	"are": true, "her": true, "his": true, "their": true, "its": true, "she": true, "he": true, "they": true,
	"photo": true, "photograph": true, "image": true, "shot": true, "light": true, "lighting": true,
}

// contentWords are text's lowercase words of three letters or more, other than common ones.
func contentWords(text string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }) {
		if len(w) > 2 && !commonWords[w] {
			out[w] = true
		}
	}
	return out
}
