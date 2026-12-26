package taste

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var (
	errProvider = plugin.Refuse(http.StatusBadGateway, "Radiance could not analyse your preferences")
	errBusy     = errors.New("the embedding model's server is busy")
)

type embedding struct {
	key, text string
	attempts  int
}

// entry embeds what a person reads of an item: its prompt (or title and tags) and the caption
// the gallery describer wrote, so a new caption refreshes its vector.
func (s *service) entry(item sample) embedding {
	text := strings.TrimSpace(item.text() + "\n" + item.caption)
	return embedding{key: s.key(text), text: text}
}

func (s *service) key(text string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{"2", s.model, text}, "\x00"))))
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
			if err := rows.Scan(&key, &raw); err != nil {
				return err
			}
			vector := make([]float64, len(raw)/4)
			for i, v := range store.DecodeVector(raw) {
				vector[i] = float64(v)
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

// fill embeds a batch in one request, and one at a time when a cloud model refuses the batch, so one
// refused text holds back only itself.
func (s *service) fill(ctx context.Context, account int64, batch []embedding) error {
	inputs := make([]string, 0, len(batch))
	for _, entry := range batch {
		text := radiance.Truncate(strings.TrimSpace(entry.text), 1200)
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
	if err != nil && radiance.CloudModel(s.model) && len(batch) > 1 {
		for i := range batch {
			err := s.fill(ctx, account, batch[i:i+1])
			if errors.Is(err, errProvider) {
				err = s.later(ctx, account, batch[i:i+1])
			}
			if err != nil {
				return err
			}
		}
		return nil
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
			unit := make([]float32, len(vector))
			for j, v := range vector {
				if norm > 0 {
					v /= norm
				}
				unit[j] = float32(v)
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
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_vectors VALUES (?, ?, ?)", account, entry.key, store.EncodeVector(unit)); err != nil {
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
