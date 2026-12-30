package learn

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// within holds a LoRA's strength to the range it takes.
func within(k library.LoRAs, name string, w float64) float64 {
	low, high := k.Of(name).Range()
	return min(max(w, low), high)
}

// ladder is the strengths Dream compares a LoRA at: strengthLadder, else five steps across its
// record's range.
func ladder(k library.LoRAs, name string) []float64 {
	r := k.Of(name).StrengthRange
	if r == nil {
		return strengthLadder
	}
	var out []float64
	for i := range 5 {
		w := math.Round((r[0]+(r[1]-r[0])*float64(i)/4)*20) / 20
		if !slices.Contains(out, w) {
			out = append(out, w)
		}
	}
	return out
}

// StackOf reads a request's LoRA stack.
func StackOf(value any) []wire.LoRA {
	var out []wire.LoRA
	raw, _ := json.Marshal(value)
	_ = json.Unmarshal(raw, &out)
	return out
}

func Names(stack []wire.LoRA) []string {
	out := make([]string, len(stack))
	for i, l := range stack {
		out[i] = l.Name
	}
	return out
}

// LoRACatalogue reads the LoRAs Radiance offers each model, without the uncensored ones for an
// account that may not use them: of an open model those Radiance applies, and of a closed one those
// it has said it applies, since asking would open it. A pause or any change to the account's Dream
// since version stops it between asks with ErrConflict.
func (s *Service) LoRACatalogue(ctx context.Context, a accounts.Account, version int64, models []string) (map[string][]string, error) {
	out := map[string][]string{}
	if !a.Access.Features["loras"] {
		return out, nil
	}
	restricted, err := library.Unoffered(ctx, s.Store, a)
	// Without the list of uncensored and unreviewed LoRAs, none can be offered safely.
	if err != nil {
		slog.Warn("Dream could not read which LoRAs it may offer", "error", err)
		return out, nil
	}
	for _, model := range models {
		if !s.running(ctx, a.ID, version) {
			return nil, core.ErrConflict
		}
		if !s.Radiance.Open(ctx, model) {
			out[model] = slices.DeleteFunc(s.Radiance.KnownLoRAs(ctx, model), func(name string) bool { return restricted[name] })
			continue
		}
		listed, err := s.Radiance.LoRANames(ctx, model)
		if err != nil {
			continue
		}
		for _, name := range listed {
			if name == "" || restricted[name] {
				continue
			}
			if !s.running(ctx, a.ID, version) {
				return nil, core.ErrConflict
			}
			if fits, _ := s.Radiance.LoRAFits(ctx, model, name); fits {
				out[model] = append(out[model], name)
			}
		}
	}
	return out, nil
}

// running reports whether the account's Dream runs unchanged since version, which its pause or any
// change to its settings ends.
func (s *Service) running(ctx context.Context, account, version int64) bool {
	var on bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT paused=0 AND version=? FROM dream_accounts WHERE account_id=?", version, account).Scan(&on)
	})
	return err == nil && on
}

// Suited keeps of each model's LoRAs those Dream may choose for it: never an acceleration LoRA,
// which only suits its own step schedule, or an edit LoRA, since Dream's images aren't edits.
func Suited(catalogue map[string][]string, k library.LoRAs) map[string][]string {
	out := map[string][]string{}
	for model, names := range catalogue {
		out[model] = slices.DeleteFunc(slices.Clone(names), func(name string) bool {
			return k.Of(name).Role == library.RoleSpeed || k.Of(name).Role == library.RoleEdit
		})
	}
	return out
}

// FitLoRAs leaves out of a request's LoRAs those that make no sense together for its prompt or
// that Radiance hasn't confirmed the model applies (fits), keeping each entry as it was written; a
// model without a family, which Dream gives only one that takes LoRAs, takes none.
func FitLoRAs(params map[string]any, k library.LoRAs, prompt, family string, fits func([]string) bool) {
	if family == "" {
		delete(params, "loras")
		return
	}
	raw, _ := json.Marshal(params["loras"])
	var entries []json.RawMessage
	if json.Unmarshal(raw, &entries) != nil || len(entries) == 0 {
		return
	}
	named := make([]string, len(entries))
	for i, entry := range entries {
		var l wire.LoRA
		_ = json.Unmarshal(entry, &l)
		named[i] = l.Name
	}
	kept := k.Combine(named, prompt, fits)
	if len(kept) == len(named) {
		return
	}
	var out []json.RawMessage
	for i, entry := range entries {
		if len(out) < len(kept) && named[i] == kept[len(out)] {
			out = append(out, entry)
		}
	}
	params["loras"] = out
	if len(out) == 0 {
		delete(params, "loras")
	}
}

// loraShare is how often a learnt idea loads a LoRA the account's comparisons or Taste favour.
const loraShare = .4

// Prefer steers a new idea's request by what comparisons taught: for loraShare of ideas a LoRA drawn
// (DrawLoRA) from the catalogue at its favoured strength, and the model's favoured guidance.
func Prefer(params map[string]any, model string, catalogue []string, k Learnt, roll float64, m Mix, rng *rand.Rand) {
	if _, set := params["loras"]; !set && roll < loraShare {
		if name := m.DrawLoRA(catalogue, func(name string) float64 { return k.Suits(name, model) }, rng); name != "" {
			params["loras"] = []wire.LoRA{k.Favoured(name)}
		}
	}
	// A distilled model keeps the guidance it was trained for, whatever comparisons taught.
	if k.Distilled[model] {
		return
	}
	if cfg, _ := k.best("cfg:" + model + ":"); cfg != "" {
		params["guidance_scale"], _ = strconv.ParseFloat(cfg, 64)
	}
}

// ownLoads is how many of the latest LoRA loads in the account's own work Dream reads.
const ownLoads = 1000

// loraUse is how the account's own work loads a LoRA: its usual strength, and its loads on each
// model.
type loraUse struct {
	strength float64
	models   map[string]int
	loads    int
}

// OwnLoRAs reads how the account's own composer, Chat and MCP results that are still there load
// each LoRA: at their median strength, and on which models. Dream's own results say nothing here.
func OwnLoRAs(ctx context.Context, tx *sql.Tx, account int64) (map[string]loraUse, error) {
	rows, err := tx.QueryContext(ctx, `SELECT coalesce((SELECT id FROM library_names WHERE kind='lora' AND alias=l.name),l.name),
		coalesce((SELECT id FROM library_names WHERE kind='model' AND alias=m.model),m.model),
		(SELECT e.value->>'strength' FROM json_each(m.settings,'$.loras') e WHERE e.value->>'name'=l.name)
		FROM media_loras l JOIN media m ON m.id=l.media_id
		WHERE l.account_id=? AND m.origin IN ('composer','chat','mcp') AND m.deleted_at IS NULL
		ORDER BY l.media_id DESC LIMIT ?`, account, ownLoads)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]loraUse{}
	strengths := map[string][]float64{}
	for rows.Next() {
		var name, model string
		var strength sql.NullFloat64
		if err := rows.Scan(&name, &model, &strength); err != nil {
			return nil, err
		}
		use := out[name]
		if use.models == nil {
			use.models = map[string]int{}
		}
		use.models[model]++
		use.loads++
		out[name] = use
		if strength.Valid {
			strengths[name] = append(strengths[name], strength.Float64)
		}
	}
	for name, list := range strengths {
		slices.Sort(list)
		use := out[name]
		use.strength = list[len(list)/2]
		out[name] = use
	}
	return out, rows.Err()
}
