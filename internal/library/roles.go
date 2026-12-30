package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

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

// roleMeanings say what each role is to the text model that suggests one.
var roleMeanings = map[Role]string{
	RoleCharacter: "one particular person or creature",
	RoleConcept:   "a kind of subject, object, garment, place or act",
	RoleEdit:      "changes to a given picture",
	RoleEnhancer:  "detail, realism or light",
	RoleMotion:    "how a video's subject or camera moves",
	RolePose:      "a stance or arrangement of bodies",
	RoleSpeed:     "fewer steps",
	RoleStyle:     "a medium or look",
}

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

// ReadLoRAs reads the shared LoRA records: a record's role and compareOnOff decide over its names,
// which are the only sign of a role. Tags and triggers are no sign, as character LoRAs often carry
// "realistic" or "detailed" too.
func ReadLoRAs(ctx context.Context, tx *sql.Tx) (LoRAs, error) {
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

// LoadLoRAs reads the shared LoRA records (ReadLoRAs).
func LoadLoRAs(ctx context.Context, db *store.Store) (k LoRAs, err error) {
	return k, db.Read(ctx, func(tx *sql.Tx) (err error) { k, err = ReadLoRAs(ctx, tx); return err })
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
	return radiance.ModelName(id)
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
	k, err := LoadLoRAs(ctx, db)
	if err != nil {
		return nil, err
	}
	return k.Combine(names, prompt, func(stack []string) bool {
		fits, _ := client.LoRAFits(ctx, model, stack...)
		return fits
	}), nil
}

// Capabilities are what Studio can send to each model, by model ID, adjusted for the Library.
func Capabilities(ctx context.Context, db *store.Store, models []radiance.Model) (map[string]capability.Set, error) {
	defaults, err := ModelDefaults(ctx, db)
	if err != nil {
		return nil, err
	}
	promptings, err := db.Models.Promptings(ctx)
	if err != nil {
		return nil, err
	}
	out := make(map[string]capability.Set, len(models))
	for _, m := range models {
		out[m.ID] = capability.ModelCapabilities(m).WithLibrary(m, defaults[m.ID].Guidance, defaults[m.ID].Steps, defaults[m.ID].Size, defaults[m.ID].Speed)
		if c := out[m.ID]; c.Kind == "video" {
			c.Cuts = promptings.Of(radiance.Kin(models, m.ID)).Cuts
			out[m.ID] = c
		}
	}
	return out, nil
}

// Generation is what Studio can send to a generation model, local or cloud, and whether id names
// one among models and the Cloud plugin's.
func Generation(ctx context.Context, db *store.Store, cloud *plugin.Cloud, models []radiance.Model, id string) (capability.Set, bool, error) {
	cards, err := Capabilities(ctx, db, models)
	if err != nil {
		return capability.Set{}, false, err
	}
	if c := cards[id]; c.Generates() {
		return c, true, nil
	}
	if cloud != nil && cloud.Generation != nil {
		if c, ok := cloud.Generation(id); ok {
			prompting, err := db.Models.Prompting(ctx, radiance.Kin(models, id))
			c.Cuts = prompting.Cuts
			return c, true, err
		}
	}
	return capability.Set{}, false, nil
}

// ModelName names a Radiance model whose card is in hand as radiance.NameOfModel names it from its
// ID: its Library record's name (saved, from ModelNames), then its card's, then its ID read as words.
func ModelName(m radiance.Model, saved string) string {
	return cmp.Or(saved, m.Metadata.Name, radiance.ModelName(m.ID))
}

// ModelNames are the names the Library's shared model records give Radiance models, by model ID.
func ModelNames(ctx context.Context, db *store.Store) (map[string]string, error) {
	names := map[string]string{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id,name FROM library_items WHERE owner_id=0 AND kind=? AND name!=''", records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, name string
			if err := rows.Scan(&id, &name); err != nil {
				return err
			}
			names[id] = name
		}
		return rows.Err()
	})
	return names, err
}
