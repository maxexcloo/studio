package chattest

// Style is the shared look a series of prompts in one chat keeps.
const Style = " Candid photograph, natural light, shallow depth of field, soft film grain, muted colors, eye level."

// Series is a first reply's prompts: one look, a new scene each.
var Series = []string{
	"A lighthouse keeper in a wool sweater climbs the spiral stairs at dawn, a brass lantern in one hand and a thermos in the other." + Style,
	"A girl on a red bicycle races along a seawall as spray from a breaking wave arcs over the railing behind her." + Style,
	"An old fisherman mends an orange net on an upturned dinghy, gulls waiting on the harbor wall beside him." + Style,
	"A baker slides a tray of cinnamon rolls into a stone oven while flour drifts through the morning light from a small window." + Style,
	"Two friends share a paper cone of hot chips on a pier bench, wind tugging at their scarves and hair." + Style,
	"A violinist practices on a rooftop among potted tomatoes, laundry lines and chimneys behind her." + Style,
	"A mechanic in grease-stained overalls laughs while wiping his hands beside a vintage blue scooter in a narrow garage." + Style,
	"A woman reads a paperback in a laundromat, folded towels stacked beside her and a dryer tumbling colors behind." + Style,
	"A boy kneels in a tide pool, holding up a small crab to the sun with both hands and wide eyes." + Style,
	"A florist arranges sunflowers in a bucket outside her shop as a tram passes in the blurred street behind." + Style,
	"A chess player in a park frowns at the board, chin on fist, pigeons gathered around the stone table." + Style,
	"A potter shapes a tall vase on a wheel, wet clay running between her fingers in a cluttered studio." + Style,
}

// Reworded are later prompts anchored on the series: the same scene with a word or two changed.
var Reworded = []string{
	"A lighthouse keeper in a wool sweater climbs the spiral stairs at dusk, a brass lantern in one hand and a mug in the other." + Style,
	"A girl on a blue bicycle races along a seawall as spray from a crashing wave arcs over the railing behind her." + Style,
	"An old fisherman mends a green net on an upturned rowboat, gulls waiting on the harbor wall beside him." + Style,
	"A baker slides a tray of croissants into a stone oven while flour drifts through the morning light from a small window." + Style,
	"Two friends share a paper cone of hot chips on a pier bench at night, wind tugging at their scarves and hair." + Style,
	"A violinist practices on a rooftop among potted herbs, laundry lines and chimneys behind him." + Style,
}
