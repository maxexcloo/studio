package tidy

import (
	"context"
	"database/sql"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// aliasRead is how many requested phrases one look compares by meaning.
const aliasRead = 300

// aliasAsks has each requested phrase not yet checked count towards one already learnt or one of
// the person's own entries that means the same, the strongest first, so learning widens what is
// there instead of adding beside it.
func (s *Service) aliasAsks(ctx context.Context, account int64, p preferences.Preferences, vectors map[string][]float32) error {
	if len(vectors) == 0 {
		return nil
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT a.kind,a.key,max(a.phrase),al.into_key IS NOT NULL FROM taste_asks a
			LEFT JOIN taste_ask_aliases al ON al.account_id=a.account_id AND al.kind=a.kind AND al.key=a.key
			WHERE a.account_id=? GROUP BY a.kind,a.key ORDER BY sum(a.weight) DESC,max(a.id)`, account)
		if err != nil {
			return err
		}
		type phrase struct {
			kind, key, text string
			checked         bool
		}
		all, err := database.Collect(rows, func(rows *sql.Rows) (ph phrase, err error) {
			return ph, rows.Scan(&ph.kind, &ph.key, &ph.text, &ph.checked)
		})
		if err != nil {
			return err
		}
		// What a new phrase may join: the person's own words and tags, and phrases checked before it.
		type target struct {
			kind, key string
			vector    []float32
		}
		var targets []target
		for _, side := range []struct {
			kind string
			refs []taste.Ref
		}{{preferences.Want, p.Likes.Refs}, {preferences.Avoid, p.Dislikes.Refs}} {
			for _, r := range side.refs {
				if v := vectors[strings.ToLower(r.ID)]; (r.Kind == "words" || r.Kind == "tags") && len(v) > 0 {
					targets = append(targets, target{side.kind, taste.Key(r.ID), v})
				}
			}
		}
		for _, ph := range all {
			v := vectors[strings.ToLower(ph.text)]
			if ph.checked || len(v) == 0 {
				if len(v) > 0 {
					targets = append(targets, target{ph.kind, ph.key, v})
				}
				continue
			}
			into := ph.key
			best := sameMeaning
			for _, t := range targets {
				if t.kind == ph.kind && t.key != ph.key && len(t.vector) == len(v) {
					if score := items.Dot(t.vector, v); score >= best {
						into, best = t.key, score
					}
				}
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO taste_ask_aliases VALUES (?,?,?,?) ON CONFLICT DO NOTHING", account, ph.kind, ph.key, into); err != nil {
				return err
			}
			if into == ph.key {
				targets = append(targets, target{ph.kind, ph.key, v})
			}
		}
		return nil
	})
}

// askPhrases are the requested phrases, those not yet checked for a meaning they share first, at most limit.
func askPhrases(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT max(a.phrase) FROM taste_asks a WHERE a.account_id=?1
		GROUP BY a.kind,a.key ORDER BY EXISTS(SELECT 1 FROM taste_ask_aliases al WHERE al.account_id=?1 AND al.kind=a.kind AND al.key=a.key),
		sum(a.weight) DESC LIMIT ?2`, account, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (s string, err error) { return s, rows.Scan(&s) })
}
