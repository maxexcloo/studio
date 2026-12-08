package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

type importedChoice struct {
	ItemID, JobID, Prompt, Title, ProfileID, Caption string
	Tags                                             []string
	LoRAs                                            []struct{ Name string }
	Settings                                         struct{ Aspect, Width, Height float64 }
}

type importedSignal struct {
	importedChoice
	Kind        string
	Also, Third importedChoice
}

func importedSamples(ctx context.Context, tx *sql.Tx, account int64) ([]sample, error) {
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT value FROM legacy_import_records
		WHERE account_id=?1 AND kind='taste' AND NOT EXISTS (SELECT 1 FROM taste_resets WHERE account_id=?1)
		ORDER BY source_key LIMIT 1`, account).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var data struct{ Signals []importedSignal }
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	// Two EXISTS so each uses its index; one with OR scans the account's media per signal.
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT j.value->>'itemId' FROM json_each(?1,'$.signals') j
		WHERE EXISTS (SELECT 1 FROM media WHERE account_id=?2 AND legacy_item_id=j.value->>'itemId')
		   OR EXISTS (SELECT 1 FROM media WHERE account_id=?2 AND legacy_key=j.value->>'itemId')`, string(raw), account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	imported := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		imported[id] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var out []sample
	seen := map[string]bool{}
	for _, signal := range data.Signals {
		if len(out) >= 160 {
			return out[:160], nil
		}
		weight := importedWeight(signal.Kind)
		if signal.Kind == "like" || signal.Kind == "dislike" || signal.Kind == "unlike" || signal.Kind == "undislike" {
			key := signal.ItemID
			if key == "" {
				key = signal.JobID
			}
			if key != "" && seen[key] {
				continue
			}
			if key != "" {
				seen[key] = true
			}
			if imported[signal.ItemID] {
				continue
			}
		}
		if weight == 0 {
			continue
		}
		for _, c := range []importedChoice{signal.importedChoice, signal.Also, signal.Third} {
			prompt := c.Prompt
			if prompt == "" {
				prompt = c.Caption
			}
			var loras []string
			for _, l := range c.LoRAs {
				if l.Name != "" {
					loras = append(loras, l.Name)
				}
			}
			shape := shapeOf(c.Settings.Width, c.Settings.Height)
			if c.Settings.Aspect > 0 {
				shape = shapeOf(c.Settings.Aspect, 1)
			}
			if prompt != "" || c.Title != "" || c.ProfileID != "" || len(c.Tags) > 0 || len(loras) > 0 {
				out = append(out, sample{prompt: prompt, title: c.Title, model: c.ProfileID,
					tags: strings.Join(c.Tags, " "), tagList: c.Tags, loras: loras, shape: shape, weight: weight})
			}
		}
	}
	return out[:min(len(out), 160)], nil
}

func importedWeight(kind string) float64 {
	switch kind {
	case "like", "preferred", "compare", "keep":
		return 1
	case "pair-both", "iterate", "calibrate-like":
		return .5
	case "dislike", "delete", "report":
		return -1
	case "pair-neither", "discard", "calibrate-pass":
		return -.5
	}
	return 0
}
