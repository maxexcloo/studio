package prompts

// Card is one reference picture that keeps a character the same across runs: its place in the
// saved character and the prompt that makes it.
type Card struct {
	Role   string `json:"role"`
	Prompt string `json:"prompt"`
}

// CharacterCards are a character's set of reference pictures. Each prompt follows the character's
// appearance, after Keep where a picture of them goes with it as a reference.
type CharacterCards struct {
	Aspect string `json:"aspect"`
	Keep   string `json:"keep"`
	Cards  []Card `json:"cards"`
}

const cardLight = " Plain light gray studio background, soft even light, sharp focus, natural skin texture, nothing else in the frame."

// Cards is the set Studio makes, in the wizard and through the characters tool.
var Cards = CharacterCards{
	Aspect: "3:4",
	Keep:   "Keep the face, hair, skin, build and clothing of the person in the reference image exactly.",
	Cards: []Card{
		{"face", "Head-and-shoulders portrait of one person facing the camera straight on, neutral relaxed expression, eyes to the camera, the whole head in frame." + cardLight},
		{"body", "Full-length picture of one person standing upright facing the camera, arms relaxed at the sides, the whole body from the top of the head to the shoes in frame with space above and below." + cardLight},
		{"angle", "Waist-up portrait of one person turned to a three-quarter view, the head and shoulders angled away from the camera, neutral expression, the far cheek and the line of the nose clearly visible." + cardLight},
		{"expressions", "Character expression sheet of one person: a neat two-by-two grid of head-and-shoulders portraits facing the camera, smiling at top left, laughing at top right, serious at bottom left and surprised at bottom right." + cardLight},
		{"scene", "Medium environmental portrait of one person standing naturally in soft daylight outdoors on a quiet city street, relaxed natural posture, candid documentary photography, sharp focus."},
	},
}
