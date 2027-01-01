package loras

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Closest is the candidate most like a LoRA by name and trigger words, one of its role first among
// equals, or "" when none resembles it.
func (k LoRAs) Closest(name string, candidates []string) string {
	was, best, most := k.Of(name), "", 0
	for _, id := range candidates {
		l := k.Of(id)
		n := 2 * (Alike(append([]string{name}, was.names...), append([]string{id}, l.names...)) + 2*Alike(was.triggers, l.triggers))
		if n > 0 && l.Role == was.Role {
			n++
		}
		if n > most {
			best, most = id, n
		}
	}
	return best
}

// Alike counts the telling words two sets of names share.
func Alike(a, b []string) int {
	telling := func(names []string) map[string]bool {
		out := map[string]bool{}
		for _, name := range names {
			for _, w := range wordsOf(name) {
				if len(w) >= 3 && w != "style" && !slices.Contains(plainWords, w) {
					out[w] = true
				}
			}
		}
		return out
	}
	n, other := 0, telling(b)
	for w := range telling(a) {
		if other[w] {
			n++
		}
	}
	return n
}

// Role is the job a LoRA does in an image or a clip.
type Role string

const (
	RoleCharacter Role = "character"
	RoleConcept   Role = "concept"
	// RoleEdit is a LoRA only edits and outpainting take, which only its record gives.
	RoleEdit     Role = "edit"
	RoleEnhancer Role = "enhancer"
	// RoleMotion is a LoRA for how a clip's subject or camera moves.
	RoleMotion Role = "motion"
	RolePose   Role = "pose"
	RoleSpeed  Role = "speed"
	RoleStyle  Role = "style"
)

// Roles are the roles a LoRA record may state.
var Roles = []Role{RoleCharacter, RoleConcept, RoleEdit, RoleEnhancer, RoleMotion, RolePose, RoleSpeed, RoleStyle}

// A stack holds at most one LoRA of each exclusive role: two of them would do the same job.
var exclusive = []Role{RoleEnhancer, RoleMotion, RolePose, RoleSpeed, RoleStyle}

// roleWords mark a role in a LoRA's name, checked in this order so "Realism Style" is an enhancer.
// A name with none of them is a concept.
var roleWords = []struct {
	role  Role
	words []string
}{
	{RoleSpeed, []string{"distill", "distillation", "distilled", "dmd", "fast", "hyper", "lcm", "lightning", "step", "steps", "turbo"}},
	{RoleEnhancer, []string{"detail", "detailed", "detailer", "details", "enhance", "enhancer", "lighting", "photorealism",
		"photorealistic", "quality", "realism", "realistic", "skin"}},
	{RoleMotion, []string{"motion", "motions", "movement", "movements"}},
	{RolePose, []string{"pose", "poses", "posing"}},
	{RoleStyle, []string{"anime", "artstyle", "cartoon", "comic", "illustration", "manga", "painting", "pixel", "sketch", "style",
		"watercolor", "watercolour"}},
	{RoleCharacter, []string{"char", "character", "celebrity", "oc", "person"}},
}

// plainWords say nothing about who a character LoRA shows, so a prompt naming them doesn't ask for it.
var plainWords = []string{"flux", "illustrious", "lora", "locon", "lycoris", "model", "pony", "sdxl", "version", "xl"}

// LoRA is what Studio knows of a LoRA when it combines LoRAs.
type LoRA struct {
	Role Role
	// OnOff compares the LoRA only with and without it.
	OnOff bool
	// Strength is the record's default strength, 0 where it gives none, and StrengthRange the
	// [low, high] it suits, nil where it gives none.
	Strength      float64
	StrengthRange []float64
	// Description is the record's description, empty without a record.
	Description string
	// Guidance is the record's prompting guidance, empty without one.
	Guidance string
	// SliderPositive and SliderNegative are a slider LoRA's poles, empty for non-sliders.
	SliderPositive string
	SliderNegative string
	names          []string
	triggers       []string
}

// Triggers are the words that call up the LoRA: its record's and those Civitai lists.
func (l LoRA) Triggers() []string { return l.triggers }

// Known reports whether the Library says what the LoRA is for: a description, guidance or trigger words.
func (l LoRA) Known() bool {
	return l.Description != "" || l.Guidance != "" || slices.ContainsFunc(l.triggers, func(t string) bool { return strings.TrimSpace(t) != "" })
}

// Leads reports whether what the LoRA is for decides what a picture or clip shows happening: a
// character, concept, motion or pose the Library describes.
func (l LoRA) Leads() bool {
	return slices.Contains([]Role{RoleCharacter, RoleConcept, RoleMotion, RolePose}, l.Role) && l.Known()
}

// LoRAs holds the Library's LoRA records by Radiance name.
type LoRAs map[string]LoRA

// RoleOf reads a LoRA's role from its names.
func RoleOf(names ...string) Role {
	var words []string
	for _, name := range names {
		words = append(words, wordsOf(name)...)
	}
	for _, r := range roleWords {
		if slices.ContainsFunc(words, func(w string) bool { return slices.Contains(r.words, w) }) {
			return r.role
		}
	}
	return RoleConcept
}

func wordsOf(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) })
}

// maxStrength is the furthest from 0 Radiance applies a LoRA; a slider's record may state more.
const maxStrength = 16

func applied(strength float64) float64 { return min(max(strength, -maxStrength), maxStrength) }

// Read reads the shared LoRA records: a record's role and compareOnOff decide over its names,
// which are the only sign of a role. Tags and triggers are no sign, as character LoRAs often carry
// "realistic" or "detailed" too.
func Read(ctx context.Context, tx *sql.Tx) (LoRAs, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,name,description,data FROM library_items WHERE owner_id=0 AND kind='loras'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := LoRAs{}
	for rows.Next() {
		var id, name, description string
		var raw []byte
		if err := rows.Scan(&id, &name, &description, &raw); err != nil {
			return nil, err
		}
		var data struct {
			Role         Role      `json:"role"`
			CompareOnOff *bool     `json:"compareOnOff"`
			Strength     float64   `json:"strength"`
			Range        []float64 `json:"strengthRange"`
			Triggers     []string  `json:"triggers"`
			Guidance     string    `json:"guidance"`
			PromptGuide  string    `json:"promptGuide"`
			Guide        string    `json:"guide"`
			Slider       *struct {
				Positive string `json:"positive"`
				Negative string `json:"negative"`
			} `json:"slider"`
			Civitai struct {
				Tags     []string `json:"tags"`
				Versions []struct {
					TrainedWords []string `json:"trainedWords"`
				} `json:"modelVersions"`
			} `json:"civitai"`
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			return nil, err
		}
		l := LoRA{
			Role:        data.Role,
			Strength:    applied(data.Strength),
			Description: description,
			Guidance:    strings.TrimSpace(cmp.Or(data.Guidance, data.PromptGuide, data.Guide)),
			names:       []string{id, name},
			triggers:    data.Triggers,
		}
		if len(data.Range) == 2 && data.Range[0] <= data.Range[1] {
			l.StrengthRange = []float64{applied(data.Range[0]), applied(data.Range[1])}
		}
		if !slices.Contains(Roles, l.Role) {
			l.Role = RoleOf(id, name)
			// Civitai's character category marks most character LoRAs, whose names rarely say so.
			if l.Role == RoleConcept && slices.ContainsFunc(data.Civitai.Tags, func(tag string) bool { return strings.EqualFold(tag, "character") }) {
				l.Role = RoleCharacter
			}
		}
		l.OnOff = l.Role == RoleEnhancer
		if data.CompareOnOff != nil {
			l.OnOff = *data.CompareOnOff
		}
		if data.Slider != nil {
			l.SliderPositive = strings.TrimSpace(data.Slider.Positive)
			l.SliderNegative = strings.TrimSpace(data.Slider.Negative)
			l.triggers = []string{data.Slider.Positive, data.Slider.Negative}
		}
		for _, v := range data.Civitai.Versions {
			l.triggers = append(l.triggers, v.TrainedWords...)
		}
		out[id] = l
	}
	return out, rows.Err()
}

// Load reads the shared LoRA records (Read).
func Load(ctx context.Context, db *store.Store) (k LoRAs, err error) {
	return k, db.Read(ctx, func(tx *sql.Tx) (err error) { k, err = Read(ctx, tx); return err })
}

// Of is what Studio knows of a LoRA: its record, or else what its Radiance name says.
func (k LoRAs) Of(name string) LoRA {
	if l, ok := k[name]; ok {
		return l
	}
	role := RoleOf(name)
	return LoRA{Role: role, OnOff: role == RoleEnhancer, names: []string{name}}
}

// Name is what the Library calls a LoRA: its record's name, else its ID read as words.
func (k LoRAs) Name(id string) string {
	if l := k[id]; len(l.names) == 2 && l.names[1] != "" {
		return l.names[1]
	}
	return modelnames.FromID(id)
}

// Range is the strengths the LoRA takes: its record's, else -2 to 2.
func (l LoRA) Range() (low, high float64) {
	if r := l.StrengthRange; r != nil {
		return r[0], r[1]
	}
	return -2, 2
}

// Rival is the LoRA in a stack that does the same job as name, if any.
func (k LoRAs) Rival(stack []string, name string) string {
	role := k.Of(name).Role
	if !slices.Contains(exclusive, role) {
		return ""
	}
	for _, other := range stack {
		if other != name && k.Of(other).Role == role {
			return other
		}
	}
	return ""
}

// Conflict says why a LoRA can't join a stack for a prompt, or "" when it can: it is a character
// the prompt doesn't ask for, or a LoRA in the stack already does its job.
func (k LoRAs) Conflict(stack []string, name, prompt string) string {
	l := k.Of(name)
	if slices.Contains(stack, name) {
		return "it is already in the stack"
	}
	if l.Role == RoleCharacter && !l.asked(prompt) {
		return "it is a character the prompt doesn't ask for"
	}
	if rival := k.Rival(stack, name); rival != "" {
		return rival + " already does its job (" + string(l.Role) + ")"
	}
	return ""
}

// asked reports whether a prompt names the LoRA or one of its triggers.
func (l LoRA) asked(prompt string) bool {
	text := strings.ToLower(prompt)
	if slices.ContainsFunc(l.triggers, func(t string) bool { return strings.TrimSpace(t) != "" && strings.Contains(text, strings.ToLower(t)) }) {
		return true
	}
	said := wordsOf(prompt)
	for _, name := range l.names {
		for _, w := range wordsOf(name) {
			if len(w) >= 3 && !slices.Contains(plainWords, w) && RoleOf(w) == RoleConcept && slices.Contains(said, w) {
				return true
			}
		}
	}
	return false
}

// Combine keeps the LoRAs, in order, that make sense together for a prompt and, given fits, that
// the model applies beside those kept before them, logging each one it leaves out and why.
func (k LoRAs) Combine(names []string, prompt string, fits func([]string) bool) []string {
	var out []string
	for _, name := range names {
		why := k.Conflict(out, name, prompt)
		if why == "" && fits != nil && !fits(append(slices.Clone(out), name)) {
			why = "the model doesn't apply it beside the LoRAs kept before it"
		}
		if why != "" {
			slog.Info("Studio left a LoRA out of a combination", "lora", name, "reason", why, "kept", out)
			continue
		}
		out = append(out, name)
	}
	return out
}

// Combination keeps the LoRAs, in order, that Radiance confirms the model applies and that make
// sense together for a prompt on it, from the shared LoRA records where the Library is on and
// otherwise from their names.
func Combination(ctx context.Context, db *store.Store, client *radiance.Client, names []string, prompt, model string) ([]string, error) {
	k, err := Load(ctx, db)
	if err != nil {
		return nil, err
	}
	return k.Combine(names, prompt, func(stack []string) bool {
		fits, _ := client.LoRAFits(ctx, model, stack...)
		return fits
	}), nil
}
