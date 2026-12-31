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
	// ByHand is a card made only when it is asked for by itself, as models seldom get it right: of three
	// each that Dream made, every angle and two sheets of expressions had a fault. Nor does a run take
	// either as a reference while there is a face with a turnaround or body (Character.References).
	ByHand bool `json:"byHand,omitempty"`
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

// CardRoles are the roles of every card, in order.
func CardRoles() []string {
	roles := make([]string, len(Cards.Cards))
	for i, card := range Cards.Cards {
		roles[i] = card.Role
	}
	return roles
}

// CharacterCards are a character's set of reference pictures. Each prompt goes before the character's
// appearance, and Keep where a picture of them goes with it as a reference.
type CharacterCards struct {
	Keep  string `json:"keep"`
	Guide string `json:"guide,omitempty"`
	Cards []Card `json:"cards"`
}

// Usual are the cards Studio makes by itself: all but those made by hand.
func (c CharacterCards) Usual() []Card {
	return slices.DeleteFunc(slices.Clone(c.Cards), func(card Card) bool { return card.ByHand })
}

const cardLight = " Pure white, seamless, shadowless studio background, soft even light, sharp focus, natural skin texture, nothing else in the frame."

// Cards is the set Studio makes, in the wizard and through the characters tool. Each prompt leads with
// its framing, as an appearance's clothes and shoes would otherwise draw a portrait out to full length.
var Cards = CharacterCards{
	Keep:  "This is the person in the reference image: keep their face, hair, skin, build and clothing. Make a new picture of that one person in the framing, pose and background described above, not those of the reference image.",
	Guide: "Save the character's name and appearance (plus any face picture), then generate each card with its aspect: its prompt, then keep where there is a reference picture, then the character's appearance, with a blank line between each. Give one reference picture alone, their face, as a second full figure can come out as a second person. Save kept results as you go: face first, then the rest. Leave out those marked byHand unless the user asks, as models seldom get them right.",
	Cards: []Card{
		{Role: "face", Aspect: "1:1", Views: 1, Shows: "one view of one person's head and shoulders, or as far down as the waist",
			Prompt: "Close-up head-and-shoulders portrait of one person, cropped at the upper chest, facing the camera straight on, neutral relaxed expression, eyes to the camera, the whole head in frame." + cardLight},
		{Role: "body", Aspect: "2:3", Stage: 1, Views: 1, Shows: "one full-length view of one person, from head to feet",
			Prompt: "Full-length picture of one person standing upright facing the camera, arms relaxed at the sides, the whole body from the top of the head to the soles of the shoes in frame, with clear space above the head and below the feet." + cardLight},
		{Role: "turnaround", Aspect: "16:9", Stage: 1, Views: 3, Shows: "three full-length views of one person side by side, from the front, the side and behind",
			Prompt: "Character turnaround sheet of one person: three full-length views side by side at the same scale, standing upright with arms relaxed at the sides, facing the camera on the left, in side profile in the middle and seen from behind on the right, the whole body from the top of the head to the shoes in frame, with the same face, hair and clothing in each." + cardLight},
		{Role: "angle", Aspect: "3:4", Stage: 2, ByHand: true, Views: 1, Shows: "one view of one person from the waist up",
			Prompt: "Waist-up portrait of one person whose head and body are both turned to a three-quarter view, looking past the camera to one side, arms relaxed at the sides, neutral expression, the far cheek and the line of the nose clearly visible." + cardLight},
		{Role: "expressions", Aspect: "3:2", Stage: 2, ByHand: true, Views: 6, Shows: "six head-and-shoulders views of one person in a grid",
			Prompt: "Character expression sheet of one person: a grid of exactly six equal close-up head-and-shoulders portraits facing the camera, three across and two down, neutral, smiling and surprised in the top row, angry, sad and frightened in the bottom row, with the same face, hair and clothing in each." + cardLight},
		{Role: "scene", Aspect: "3:4", Stage: 2, Views: 1, Shows: "one view of one person outdoors, from the waist up or longer",
			Prompt: "Medium environmental portrait of one person alone, standing naturally in soft daylight outdoors on a quiet city street, relaxed natural posture, candid documentary photography, sharp focus."},
	},
}

// Malformed is what a vision model calls a plain error in how a person is formed, NoFault what it
// doesn't, and Unsure what it answers in doubt, which goes last.
const (
	Malformed = "a plain error in a body: a head, arm, hand or leg that would be in view is missing or stops short, or there is one too many, or a face is doubled, or bodies or limbs are fused into one another"
	NoFault   = "No body that is unusual by design, such as one lacking a limb or with an artificial one, no people who touch, hold or overlap each other, no reflection in a mirror, glass or water, no shadow, nothing hidden by clothes, a pocket, a thing, the pose or a side view, and no limb cut off by the edge of the picture, is an error."
	Unsure    = `Where you can't be sure, "whole" is true.`
)

// CheckCharacter asks a vision model whether a finished picture shows what its card should, with no
// fault in how the character of this appearance is formed.
func CheckCharacter(card Card, appearance string) string {
	return Lines("This AI-generated reference picture of a character should show "+card.Shows+".",
		`Read the description first: whatever it says of the character's body is meant and never a fault.`,
		`"count" is how many times the character appears, whole or in part. Count someone else only where they stand beside the character as their equal in the picture, never passers-by, a crowd, a shadow or a reflection in a mirror, glass or water.`,
		`"whole" is false only for `+Malformed+`, or where the picture shows far more or far less of the person than it should.`,
		NoFault+" "+Unsure,
		`"fault" says in a few plain words what is wrong, or is empty where nothing is.`,
		Data("the description"), JSON(`{"count": <number>, "whole": true or false, "fault": "<what is wrong>"}`)) +
		"\nDescription: " + appearance
}

// WriteCharacter asks for a character's name and appearance from what is known of them.
var WriteCharacter = Lines(`Write a character: a reusable description from the words, pictures, or both (where they disagree, the words win).`,
	`"appearance" is one concrete 30 to 70 word line naming lasting physical traits (apparent age, build, skin, facial features, eyes, hair, marks) and usual clothing/accessories; leave out pose, expression, setting, lighting, camera and style.`,
	`State apparent age accurately as shown or described. "name" is the given name or a fitting invented first name; never identify real people.`,
	Data("the words and any description of a picture"), JSON(`{"name": "<name>", "appearance": "<appearance>"}`))
