package taste

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

var errProvider = errors.New("Taste provider unavailable")

type embedding struct {
	key, text, path string
	attempts        int
}

func (s *service) entry(item sample) embedding {
	var path string
	if s.captionModel != "" && item.kind == "image" {
		path = item.path
	}
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{"1", s.model, s.captionModel, path, item.text()}, "\x00"))))
	return embedding{key: key, text: item.text(), path: path}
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
		if entry.path != "" {
			caption, err := s.caption(ctx, store.Media{Path: entry.path})
			if err != nil {
				return err
			}
			text = strings.TrimSpace(text + "\n" + caption)
		}
		if text == "" {
			text = "Untitled media"
		}
		inputs = append(inputs, text)
	}
	vectors, err := s.Embed(ctx, s.model, inputs)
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

func (s *service) caption(ctx context.Context, image store.Media) (string, error) {
	file, err := s.Media.Open(image, true)
	if err != nil {
		return "", err
	}
	defer file.Close()
	const maxSize = 1 << 20
	body, err := io.ReadAll(io.LimitReader(file, maxSize+1))
	if err != nil || len(body) > maxSize {
		return "", errProvider
	}
	caption, err := s.Radiance.Caption(ctx, s.captionModel, "data:image/webp;base64,"+base64.StdEncoding.EncodeToString(body))
	if err != nil {
		return "", errProvider
	}
	return truncate(caption, 320), nil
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
