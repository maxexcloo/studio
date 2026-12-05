package taste

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

var (
	errProvider = errors.New("Taste provider unavailable")
	errBusy     = errors.New("Radiance is busy")
)

type embedding struct {
	key, text string
	attempts  int
}

// entry embeds what a person reads of an item: its prompt (or title and tags) and the caption
// the gallery describer wrote, so a new caption refreshes its vector.
func (s *service) entry(item sample) embedding {
	text := strings.TrimSpace(item.text() + "\n" + item.caption)
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{"2", s.model, text}, "\x00"))))
	return embedding{key: key, text: text}
}

func (s *service) vectors(ctx context.Context, account int64, samples []sample) ([][]float64, error) {
	entries := make([]embedding, len(samples))
	keys := make([]string, len(samples))
	for i, item := range samples {
		entries[i] = s.entry(item)
		keys[i] = entries[i].key
	}
	list, _ := json.Marshal(keys)
	values := map[string][]float64{}
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT key,value FROM taste_vectors
			WHERE account_id=? AND key IN (SELECT value FROM json_each(?))`, account, string(list))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			var raw []byte
			var vector []float64
			if err := rows.Scan(&key, &raw); err != nil {
				return err
			}
			if err := json.Unmarshal(raw, &vector); err != nil {
				return err
			}
			values[key] = vector
		}
		return rows.Err()
	}); err != nil {
		return nil, err
	}
	out := make([][]float64, len(keys))
	var missing []embedding
	for i, key := range keys {
		if v, ok := values[key]; ok {
			out[i] = v
		} else {
			missing = append(missing, entries[i])
		}
	}
	if len(missing) > 0 {
		err := s.Store.Write(ctx, func(tx *sql.Tx) error { return s.enqueue(ctx, tx, account, missing) })
		if err != nil {
			return nil, err
		}
		s.signal()
	}
	return out, nil
}

func (s *service) fill(ctx context.Context, account int64, batch []embedding) error {
	inputs := make([]string, 0, len(batch))
	for _, entry := range batch {
		text := truncate(strings.TrimSpace(entry.text), 1200)
		if text == "" {
			text = "Untitled media"
		}
		inputs = append(inputs, text)
	}
	var vectors [][]float64
	err := s.Background.Do(ctx, radiance.Embedding, s.model, func(ctx context.Context) (err error) {
		ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
		vectors, err = s.Embed(ctx, s.model, inputs)
		return err
	})
	if radiance.Busy(err) || ctx.Err() != nil {
		return errBusy
	}
	if err != nil || len(vectors) != len(batch) || len(vectors[0]) == 0 {
		return errProvider
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		for i, entry := range batch {
			vector := vectors[i]
			if len(vector) != len(vectors[0]) {
				return errProvider
			}
			var norm float64
			for _, v := range vector {
				norm = math.Hypot(norm, v)
			}
			if norm > 0 {
				for j := range vector {
					vector[j] /= norm
				}
			}
			raw, err := json.Marshal(vector)
			if err != nil {
				return errProvider
			}
			saved, err := tx.ExecContext(ctx, "DELETE FROM taste_work WHERE account_id=? AND key=?", account, entry.key)
			if err != nil {
				return err
			}
			n, err := saved.RowsAffected()
			if err != nil {
				return err
			}
			if n == 0 {
				continue
			}
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_vectors VALUES (?, ?, ?)", account, entry.key, raw); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM taste_vectors WHERE rowid IN (
			SELECT rowid FROM taste_vectors WHERE account_id=? ORDER BY rowid DESC LIMIT -1 OFFSET 2048)`, account)
		return err
	})
}

func (s *service) scores(ctx context.Context, account int64, training, candidates []sample) ([]float64, error) {
	scores := make([]float64, len(candidates))
	all := append(slices.Clone(training), candidates...)
	vectors, err := s.vectors(ctx, account, all)
	if err != nil {
		return nil, err
	}
	var centroid []float64
	var total float64
	for i, item := range training {
		if len(vectors[i]) == 0 {
			continue
		}
		if centroid == nil {
			centroid = make([]float64, len(vectors[i]))
		}
		if len(vectors[i]) != len(centroid) {
			continue
		}
		total += math.Abs(item.weight)
		for j, v := range vectors[i] {
			centroid[j] += v * item.weight
		}
	}
	if total == 0 {
		return scores, nil
	}
	for i, vector := range vectors[len(training):] {
		if len(vector) != len(centroid) {
			continue
		}
		for j, v := range vector {
			scores[i] += v * centroid[j] / total
		}
	}
	return scores, nil
}

func truncate(text string, length int) string {
	for i := range text {
		if length == 0 {
			return text[:i]
		}
		length--
	}
	return text
}
