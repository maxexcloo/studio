package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"strings"
	"sync"

	"modernc.org/sqlite"

	"github.com/maxexcloo/studio/internal/safety"
)

// `lora_key(name)` is LoRAKey, and `refused(prompt)` is whether Studio refuses the prompt for sexualising anyone not clearly an
// adult, so what Taste and Dream learn from leaves it out.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("lora_key", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		name, _ := args[0].(string)
		return LoRAKey(name), nil
	})
	// Taste and Dream read the same prompts over and over, so each one's answer is kept.
	var mu sync.Mutex
	known := map[[sha256.Size]byte]bool{}
	sqlite.MustRegisterDeterministicScalarFunction("refused", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		prompt, _ := args[0].(string)
		key := sha256.Sum256([]byte(prompt))
		mu.Lock()
		refused, ok := known[key]
		mu.Unlock()
		if ok {
			return refused, nil
		}
		refused = safety.Refused(prompt)
		mu.Lock()
		defer mu.Unlock()
		if len(known) >= 50000 {
			clear(known)
		}
		known[key] = refused
		return refused, nil
	})
}

// LoRAKey is a LoRA's name however a request spells it: in any case, in a folder or not, with or
// without its file's extension and a strength.
func LoRAKey(name string) string {
	name, _, _ = strings.Cut(strings.ToLower(name), ":")
	name = strings.TrimSpace(name[strings.LastIndexAny(name, `/\`)+1:])
	return strings.TrimSuffix(name, ".safetensors")
}

// LineageText is what an account's items and everything they came from say of themselves: the
// prompt, title, caption and tags of each, its parent and the references its job sent, all the way
// back, deleted ones too. Uploads and imports have no prompt, so their caption and tags speak for them.
func (s *Store) LineageText(ctx context.Context, account int64, ids []int64) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	var texts []string
	err = s.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH RECURSIVE line(id) AS (
			  SELECT value FROM json_each(?2)
			  UNION SELECT m.parent_id FROM line l JOIN media m ON m.id=l.id AND m.account_id=?1 WHERE m.parent_id IS NOT NULL
			  UNION SELECT r.media_id FROM line l JOIN media m ON m.id=l.id AND m.account_id=?1
			    JOIN job_references r ON r.job_id=m.job_id WHERE r.media_id IS NOT NULL)
			SELECT m.prompt,m.title,m.caption,m.tags FROM line l JOIN media m ON m.id=l.id AND m.account_id=?1`, account, string(list))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var prompt, title, caption, tags sql.NullString
			if err := rows.Scan(&prompt, &title, &caption, &tags); err != nil {
				return err
			}
			texts = append(texts, prompt.String, title.String, caption.String, tags.String)
		}
		return rows.Err()
	})
	return texts, err
}

// Resources is what the Library says of a job's models and LoRAs (their names, descriptions, tags
// and trigger words) and whether any of them is marked uncensored.
func (s *Store) Resources(ctx context.Context, models, loras []string) (texts []string, explicit bool, err error) {
	keys := make([]string, len(loras))
	for i, name := range loras {
		keys[i] = LoRAKey(name)
	}
	names, err := json.Marshal(map[string][]string{"loras": keys, "models": models})
	if err != nil {
		return nil, false, err
	}
	err = s.Read(ctx, func(tx *sql.Tx) error {
		// Library makes the table as Studio starts; a store opened without it holds no records.
		var library bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_items')").Scan(&library); err != nil || !library {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT i.name,i.description,i.uncensored,
			coalesce(i.data->>'$.tags',''),coalesce(i.data->>'$.triggers',''),coalesce(i.data->>'$.slider',''),
			coalesce((SELECT group_concat(v.value->>'$.trainedWords',' ') FROM json_each(i.data,'$.civitai.modelVersions') v
				WHERE v.value->>'$.id'=i.data->>'$.versionId'),'')
			FROM library_items i WHERE i.owner_id=0
			AND (i.kind='models' AND i.id IN (SELECT value FROM json_each(?1,'$.models'))
				OR i.kind='loras' AND lora_key(i.id) IN (SELECT value FROM json_each(?1,'$.loras')))`, string(names))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name, description, tags, triggers, slider, trained string
			var uncensored bool
			if err := rows.Scan(&name, &description, &uncensored, &tags, &triggers, &slider, &trained); err != nil {
				return err
			}
			texts = append(texts, name, safety.Described(description), tags, triggers, slider, trained)
			explicit = explicit || uncensored
		}
		return rows.Err()
	})
	return texts, explicit, err
}
