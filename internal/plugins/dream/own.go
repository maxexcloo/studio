package dream

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strconv"
	"strings"
)

// ownLoads is how many of the latest LoRA loads in the account's own work Dream reads.
const ownLoads = 1000

// loraUse is how the account's own work loads a LoRA: its usual strength, and its loads on each
// model.
type loraUse struct {
	strength float64
	models   map[string]int
	loads    int
}

// ownLoRAs reads how the account's own composer, Chat and MCP results that are still there load
// each LoRA: at their median strength, and on which models. Dream's own results say nothing here.
func ownLoRAs(ctx context.Context, tx *sql.Tx, account int64) (map[string]loraUse, error) {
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

// recorded is a LoRA at the strength Dream starts it from: the account's usual one for it in its
// own work, else its Library record's, else full strength, held to the record's range.
func (k learnt) recorded(name string) lora {
	return lora{Name: name, Weight: within(k.loras, name, cmp.Or(k.own[name].strength, k.loras.Of(name).Strength, 1))}
}

// favoured is a LoRA at the strength the account's comparisons favour, else as recorded.
func (k learnt) favoured(name string) lora {
	l := k.recorded(name)
	if strength, _ := k.best("strength:" + name + "@"); strength != "" {
		l.Weight, _ = strconv.ParseFloat(strength, 64)
		l.Weight = within(k.loras, name, l.Weight)
	}
	return l
}

// best is what the account's comparisons prefer most of what starts with prefix, and by how much.
func (k learnt) best(prefix string) (name string, top float64) {
	for attr, score := range k.scores {
		if rest, ok := strings.CutPrefix(attr, prefix); ok && score > top {
			name, top = rest, score
		}
	}
	return name, top
}

// suits weighs a LoRA on a model by what the account's comparisons taught of it and where its own work
// loads it (paired).
func (k learnt) suits(name, model string) float64 {
	return min(max(scoreFloor, 1+k.scores["lora:"+name]), scoreCeiling) * k.paired(name, model)
}

// paired weighs a LoRA on a model by the share of the account's own loads of it made on that
// model, up to double; a LoRA their own work never loads weighs the same on every model.
func (k learnt) paired(name, model string) float64 {
	use := k.own[name]
	if use.loads == 0 {
		return 1
	}
	return 1 + float64(use.models[model])/float64(use.loads)
}
