package prompts

import "slices"

// Card is one reference picture that keeps a character the same across runs: its place in the
// saved character, its shape and the prompt that makes it.
type Card struct {
	Role   string `json:"role"`
	Aspect string `json:"aspect"`
	// Stage orders the pictures: each is made from those of the stages before it.
	Stage  int    `json:"-"`
	Prompt string `json:"prompt"`
	// Shows is what the finished picture should show, and Views how many times it shows the person.
	Shows string `json:"-"`
	Views int    `json:"-"`
}

// CardOf is the card of a role, false for an unknown one.
func CardOf(role string) (Card, bool) {
	i := slices.IndexFunc(Cards.Cards, func(card Card) bool { return card.Role == role })
	if i < 0 {
		return Card{}, false
	}
	return Cards.Cards[i], true
}

// CharacterCards are a character's set of reference pictures. Each prompt follows the character's
// appearance, after Keep where a picture of them goes with it as a reference.
type CharacterCards struct {
	Keep  string `json:"keep"`
	Guide string `json:"guide,omitempty"`
	Cards []Card `json:"cards"`
}

const cardLight = " Pure white, seamless, shadowless studio background, soft even light, sharp focus, natural skin texture, nothing else in the frame."

// Cards is the set Studio makes, in the wizard and through the characters tool.
var Cards = CharacterCards{
	Keep:  "Keep the face, hair, skin, build and clothing of the person in the reference image exactly.",
	Guide: "Save the character's name and appearance (plus any face picture), then generate each card prompt with that character and each card's aspect—prepending keep when a reference picture exists—saving kept results as you go: face first, then body and turnaround, then the rest.",
	Cards: []Card{
		{"face", "3:4", 0, "Head-and-shoulders portrait of one person facing the camera straight on, neutral relaxed expression, eyes to the camera, the whole head in frame." + cardLight,
			"one head-and-shoulders view of one person", 1},
		{"body", "3:4", 1, "Full-length picture of one person standing upright facing the camera, arms relaxed at the sides, the whole body from the top of the head to the shoes in frame with space above and below." + cardLight,
			"one full-length view of one person", 1},
		{"turnaround", "16:9", 1, "Character turnaround sheet of one person: three full-length views side by side at the same scale, standing upright with arms relaxed at the sides, facing the camera on the left, in side profile in the middle and seen from behind on the right, the whole body from the top of the head to the shoes in frame, with the same face, hair and clothing in each." + cardLight,
			"three full-length views of one person side by side, from the front, the side and behind", 3},
		{"angle", "3:4", 2, "Waist-up portrait of one person turned to a three-quarter view, the head and shoulders angled away from the camera, neutral expression, the far cheek and the line of the nose clearly visible." + cardLight,
			"one view of one person from the waist up", 1},
		{"expressions", "3:2", 2, "Character expression sheet of one person: a neat grid of six equal head-and-shoulders portraits facing the camera, three across and two down, neutral, smiling and surprised in the top row, angry, sad and frightened in the bottom row, with the same face, hair and clothing in each." + cardLight,
			"six head-and-shoulders views of one person in a grid", 6},
		{"scene", "3:4", 2, "Medium environmental portrait of one person standing naturally in soft daylight outdoors on a quiet city street, relaxed natural posture, candid documentary photography, sharp focus.",
			"one view of one person outdoors", 1},
	},
}

// CheckCharacter asks a vision model whether a finished picture shows what its card should, with no
// fault in how the character of this appearance is formed.
func CheckCharacter(card Card, appearance string) string {
	return Lines("This AI-generated reference picture of a character should show "+card.Shows+".",
		`Read the description first: whatever it says of the character's body, such as a limb they lack or one that is artificial, is meant and never a fault.`,
		`"count" is how many times the character appears, whole or in part. Count someone else only where they stand beside the character as their equal in the picture, never passers-by, a crowd, a reflection or a shadow.`,
		`"whole" is false only for a plain error in a body: a head, arm, hand or leg that would be in view is missing or stops short, or there is one too many, or a face is doubled, or bodies or limbs run into each other.`,
		`Nothing hidden by clothes, a pocket, a thing, the pose or a side view, and nothing cut off by the edge of the picture, is an error. Where you can't be sure, "whole" is true.`,
		`"fault" says in a few plain words what is wrong, or is empty where nothing is.`,
		Data("the description"), JSON(`{"count": <number>, "whole": true or false, "fault": "<what is wrong>"}`)) +
		"\nDescription: " + appearance
}

// WriteCharacter asks for a character's name and appearance from what is known of them.
var WriteCharacter = Lines(`Write a character: a reusable description from the words, pictures, or both (where they disagree, the words win).`,
	`"appearance" is one concrete 30 to 70 word line naming lasting physical traits (apparent age, build, skin, facial features, eyes, hair, marks) and usual clothing/accessories; leave out pose, expression, setting, lighting, camera and style.`,
	`State apparent age accurately as shown or described. "name" is the given name or a fitting invented first name; never identify real people.`,
	Data("the words and any description of a picture"), JSON(`{"name": "<name>", "appearance": "<appearance>"}`))
