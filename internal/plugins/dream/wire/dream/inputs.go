package wire

import (
	"encoding/json"
	"log/slog"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// LoRA is one entry of a request's LoRA stack.
type LoRA struct {
	Name   string  `json:"name"`
	Weight float64 `json:"weight"`
}

// UnmarshalJSON also reads "name:weight", as an item's settings give a request's LoRAs.
func (l *LoRA) UnmarshalJSON(raw []byte) error {
	type entry LoRA
	var text string
	if json.Unmarshal(raw, &text) != nil {
		return json.Unmarshal(raw, (*entry)(l))
	}
	*l = LoRA{Name: text, Weight: 1}
	if i := strings.LastIndex(text, ":"); i > 0 {
		if weight, err := strconv.ParseFloat(text[i+1:], 64); err == nil {
			*l = LoRA{Name: text[:i], Weight: weight}
		}
	}
	return nil
}

// Inputs is what a card was made from, kept as its Why and read again when its jobs are built.
type Inputs struct {
	Project string   `json:"project,omitempty"`
	Likes   []string `json:"likes,omitempty"`
	Styles  string   `json:"styles,omitempty"`
	Sides   []Side   `json:"sides,omitempty"`
	Prompts []string `json:"prompts,omitempty"`
	Model   string   `json:"model,omitempty"`
	// Title names what a written idea shows, in a few words.
	Title      string  `json:"title,omitempty"`
	References []int64 `json:"referenceIds,omitempty"`
	Steered    int64   `json:"steeredBy,omitempty"`
	SourceID   int64   `json:"sourceMedia,omitempty"`
	// Params are request settings every member keeps, such as a source's LoRAs and size.
	Params map[string]any `json:"params,omitempty"`
	Series string         `json:"series,omitempty"`
	// Change names the Library change template a change card applies, and Mode whether it edits
	// the image itself or recreates it with the source's seed.
	Change string `json:"change,omitempty"`
	Mode   string `json:"mode,omitempty"`
	// Roles are the references' roles, in order; without one a reference takes its kind's default.
	Roles []string `json:"referenceRoles,omitempty"`
	// Muted are the reference clips sent without their sound.
	Muted []int64 `json:"mutedReferences,omitempty"`
	// Characters are the saved characters a project's idea shows, whose pictures its jobs take as
	// references where their model does.
	Characters []int64 `json:"characters,omitempty"`
	// Character is whom a character card holds.
	Character *CharacterInput `json:"character,omitempty"`
	// Saved is the outside item a saved card is made from.
	Saved *SavedInput `json:"saved,omitempty"`
	// Offered are the LoRAs its writer could load, which each took a turn by it.
	Offered []string `json:"offeredLoras,omitempty"`
	// Ideas are those chosen for the card, as steps of Prompt History: one, or one for each of Prompts.
	Ideas []provenance.PromptStep `json:"ideas,omitempty"`
	// Guides name the prompting guides its prompt was written to, or each of Prompts.
	Guides []string `json:"guides,omitempty"`
	// Writer is the text model that wrote the card's prompt, or its sides' where it has Prompts.
	Writer string `json:"writer,omitempty"`
	// Unadapted says a remade clip keeps its prompt though its model reads another form.
	Unadapted bool `json:"unadapted,omitempty"`
	// Unscripted says a clip keeps its prompt, as no text model wrote how it moves.
	Unscripted bool `json:"unscripted,omitempty"`
}

// SavedInput is an item the person saved on an outside site, which Dream makes something of without
// showing any model the item itself.
type SavedInput struct {
	Site string `json:"site"`
	Key  string `json:"key"`
	// Kind is what was saved, image or video, which its card makes too.
	Kind string `json:"kind"`
	// Recreate keeps close to the item; without it the item only inspires something new.
	Recreate bool `json:"recreate,omitempty"`
	// Seen is what a vision model saw in its still, where nothing says what it shows, and Looked whether
	// one was asked, so a card is never looked at twice.
	Seen   string `json:"seen,omitempty"`
	Looked bool   `json:"looked,omitempty"`
}

// Side is one variant of a comparison: same idea and seed, one setting changed.
type Side struct {
	// Label says what sets the side apart, empty where that is a model without a name.
	Label  string         `json:"label"`
	Model  string         `json:"model,omitempty"`
	Params map[string]any `json:"params,omitempty"`
}

func WithInputs(c Card, in Inputs) Card {
	c.Inputs, _ = json.Marshal(in)
	return c
}

// ClipWriting is what a video card's motion writer is given: the picture its clip opens on (an image, or a
// clip it continues), none for a new idea, which opens on the card's prompt; the
// project's Animate theme; their taste lines, exclusions and disliked phrases; and any candidate
// LoRAs offered for the motion writer to select only where they fit.
type ClipWriting struct {
	Opening int64
	Theme   string
	// Choice is Pick for Me's as the theme, made for the picture as the clip is written.
	Choice templates.Choice
	// Modifiers is the choice of a ticked Animate modifier, or none, made for the picture as the clip is written
	// and folded into its motion.
	Modifiers templates.Choice
	// Decided are the parts of the clip the theme settles, and Talk says it asks for
	// people to speak.
	Decided  motion.Parts
	Talk     bool
	Taste    []string
	Context  string
	Excluded []string
	Avoided  []string
	Offered  []LoRA
	Known    loras.LoRAs
	// Approach is how to treat a model whose results have been liked less.
	Approach string
}

// ReadInputs is a card's Inputs as stored, empty where it has none. One that can't be read is as if it had
// none, and logged, since nothing stored should be.
func ReadInputs(raw []byte) Inputs {
	var in Inputs
	if len(raw) == 0 {
		return in
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		slog.Warn("Could not read what a Dream card was made from", "error", err)
	}
	return in
}
