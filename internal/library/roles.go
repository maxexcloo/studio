package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Role is the job a LoRA does in an image.
type Role string

const (
	RoleCharacter Role = "character"
	RoleConcept   Role = "concept"
	RoleEnhancer  Role = "enhancer"
	RolePose      Role = "pose"
	RoleSpeed     Role = "speed"
	RoleStyle     Role = "style"
)

var roles = []Role{RoleCharacter, RoleConcept, RoleEnhancer, RolePose, RoleSpeed, RoleStyle}

// A stack holds at most one LoRA of each exclusive role: two of them would do the same job.
var exclusive = []Role{RoleEnhancer, RolePose, RoleSpeed, RoleStyle}

// roleWords mark a role in a LoRA's name, checked in this order so "Realism Style" is an enhancer.
// A name with none of them is a concept.
var roleWords = []struct {
	role  Role
	words []string
}{
	{RoleSpeed, []string{"distill", "distillation", "distilled", "dmd", "fast", "hyper", "lcm", "lightning", "step", "steps", "turbo"}},
	{RoleEnhancer, []string{"detail", "detailed", "detailer", "details", "enhance", "enhancer", "lighting", "photorealism",
		"photorealistic", "quality", "realism", "realistic", "skin"}},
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
	OnOff    bool
	Family   string
	names    []string
	triggers []string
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

// ReadLoRAs reads the shared LoRA records: a record's role and compareOnOff decide over its names,
// which are the only sign of a role. Tags and triggers are no sign, as character LoRAs often carry
// "realistic" or "detailed" too.
func ReadLoRAs(ctx context.Context, tx *sql.Tx) (LoRAs, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,name,data FROM library_items WHERE owner_id=0 AND kind='loras'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := LoRAs{}
	for rows.Next() {
		var id, name string
		var raw []byte
		if err := rows.Scan(&id, &name, &raw); err != nil {
			return nil, err
		}
		var data struct {
			Role         Role     `json:"role"`
			CompareOnOff *bool    `json:"compareOnOff"`
			Family       string   `json:"family"`
			Triggers     []string `json:"triggers"`
			Civitai      struct {
				Tags     []string `json:"tags"`
				Versions []struct {
					TrainedWords []string `json:"trainedWords"`
				} `json:"modelVersions"`
			} `json:"civitai"`
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			return nil, err
		}
		l := LoRA{Role: data.Role, Family: data.Family, names: []string{id, name}, triggers: data.Triggers}
		if !slices.Contains(roles, l.Role) {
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
		for _, v := range data.Civitai.Versions {
			l.triggers = append(l.triggers, v.TrainedWords...)
		}
		out[id] = l
	}
	return out, rows.Err()
}

// Of is what Studio knows of a LoRA: its record, or else what its Radiance name says.
func (k LoRAs) Of(name string) LoRA {
	if l, ok := k[name]; ok {
		return l
	}
	role := RoleOf(name)
	return LoRA{Role: role, OnOff: role == RoleEnhancer, names: []string{name}}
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

// Conflict says why a LoRA can't join a stack for a prompt on a model of a family, or "" when it
// can: it belongs to another family, it is a character the prompt doesn't ask for, or a LoRA in
// the stack already does its job.
func (k LoRAs) Conflict(stack []string, name, prompt, family string) string {
	l := k.Of(name)
	if slices.Contains(stack, name) {
		return "it is already in the stack"
	}
	if l.Family != "" && family != "" && !strings.EqualFold(l.Family, family) {
		return "it is made for " + l.Family + " models, not " + family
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

// Combine keeps the LoRAs, in order, that make sense together for a prompt on a model of a
// family, logging each one it leaves out and why.
func (k LoRAs) Combine(names []string, prompt, family string) []string {
	var out []string
	for _, name := range names {
		if why := k.Conflict(out, name, prompt, family); why != "" {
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
	names = slices.DeleteFunc(slices.Clone(names), func(name string) bool {
		fits, _ := client.LoRAFits(ctx, model, name)
		return !fits
	})
	var k LoRAs
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { k, err = ReadLoRAs(ctx, tx); return err }); err != nil {
		return nil, err
	}
	family, err := client.Family(ctx, model)
	if err != nil {
		return nil, err
	}
	return k.Combine(names, prompt, family), nil
}

// LoRAFamilies are the families the Library's LoRA records are made for, lowercased.
func LoRAFamilies(ctx context.Context, db *store.Store) (map[string]bool, error) {
	families := map[string]bool{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		k, err := ReadLoRAs(ctx, tx)
		for _, l := range k {
			if l.Family != "" {
				families[strings.ToLower(l.Family)] = true
			}
		}
		return err
	})
	return families, err
}

// Capabilities are what Studio can send to each model, by model ID, adjusted for the Library.
func Capabilities(ctx context.Context, db *store.Store, models []radiance.Model) (map[string]queue.Capabilities, error) {
	families, err := LoRAFamilies(ctx, db)
	if err != nil {
		return nil, err
	}
	defaults, err := ModelDefaults(ctx, db)
	if err != nil {
		return nil, err
	}
	out := make(map[string]queue.Capabilities, len(models))
	for _, m := range models {
		out[m.ID] = queue.ModelCapabilities(m).WithLibrary(m, defaults[m.ID].Guidance, defaults[m.ID].Steps, families)
	}
	return out, nil
}

// ModelNames are the names the Library's shared model records give Radiance models, by model ID.
func ModelNames(ctx context.Context, db *store.Store) (map[string]string, error) {
	names := map[string]string{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id,name FROM library_items WHERE owner_id=0 AND kind=? AND name!=''", modelKind)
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
