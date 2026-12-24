package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"strings"

	"modernc.org/sqlite"

	"github.com/maxexcloo/studio/internal/safety"
)

// `refused(prompt)` is whether Studio refuses the prompt for sexualising anyone not clearly an
// adult, so what Taste and Dream learn from leaves it out.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("refused", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		prompt, _ := args[0].(string)
		return safety.Refused(prompt), nil
	})
	// `refused_terms(text)` are the youth terms that make it refused, joined by commas, or NULL.
	sqlite.MustRegisterDeterministicScalarFunction("refused_terms", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		text, _ := args[0].(string)
		if terms := safety.Terms(text); len(terms) > 0 {
			return strings.Join(terms, ","), nil
		}
		return nil, nil
	})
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
