package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// strengthCharacters bounds what a model's record tells a writer.
const strengthCharacters = 1200

// Strengths are what a model's Library record says it does best, for a prompt writer to play to: its
// description, tags, trigger words and guidance, "" where it says nothing or the account may not use
// the model.
func Strengths(ctx context.Context, db *store.Store, a accounts.Account, model string) (string, error) {
	e, err := records.Get(ctx, db, 0, records.ModelKind, model)
	if errors.Is(err, sql.ErrNoRows) || err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	// Another kind of value under one of these names, as an old record may hold, says nothing.
	var data map[string]any
	if err := json.Unmarshal(e.Data, &data); err != nil {
		return "", err
	}
	words := func(key string) string {
		list, _ := data[key].([]any)
		var out []string
		for _, value := range list {
			if text, _ := value.(string); strings.TrimSpace(text) != "" {
				out = append(out, strings.TrimSpace(text))
			}
		}
		return strings.Join(out, ", ")
	}
	guidance, _ := data["guidance"].(string)
	var parts []string
	for _, part := range [][2]string{{"", e.Description}, {"tags: ", words("tags")}, {"triggers: ", words("triggers")}, {"guidance: ", guidance}} {
		if text := strings.TrimSpace(part[1]); text != "" {
			parts = append(parts, part[0]+text)
		}
	}
	return radiance.Line(strings.Join(parts, "; "), strengthCharacters), nil
}

// ModelsAdded is when each model's shared record was first saved or, where later, last turned back
// on, in Unix milliseconds by model ID.
func ModelsAdded(ctx context.Context, tx *sql.Tx) (map[string]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,saved_at,coalesce(data->>'enabled',1) FROM library_item_versions
		WHERE owner_id=0 AND kind=? ORDER BY id,version`, records.ModelKind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	added, on := map[string]int64{}, map[string]bool{}
	for rows.Next() {
		var id string
		var at int64
		var enabled bool
		if err := rows.Scan(&id, &at, &enabled); err != nil {
			return nil, err
		}
		if _, known := added[id]; !known || enabled && !on[id] {
			added[id] = at
		}
		on[id] = enabled
	}
	return added, rows.Err()
}
