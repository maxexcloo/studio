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
	sample
	key    string
	vector []float64
	media  store.Media
}

func (s *service) vectors(ctx context.Context, account int64, samples []sample) ([][]float64, error) {
	order := make([]*embedding, len(samples))
	items := map[string]*embedding{}
	var unique []*embedding
	media := map[int64]store.Media{}
	for i, item := range samples {
		entry := embedding{sample: item}
		if s.captionModel != "" && item.id != 0 {
			m, found := media[item.id]
			if !found {
				var err error
				m, err = s.Store.Media(ctx, account, item.id)
				if err != nil {
					return nil, err
				}
				media[item.id] = m
			}
			if m.Kind == "image" {
				entry.media = m
			}
		}
		entry.key = fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{"1", s.model, s.captionModel, entry.media.Path, item.text()}, "\x00"))))
		if existing, ok := items[entry.key]; ok {
			order[i] = existing
			continue
		}
		items[entry.key] = &entry
		order[i] = &entry
		unique = append(unique, &entry)
	}
	var missing []*embedding
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		for _, entry := range unique {
			var raw []byte
			err := tx.QueryRowContext(ctx, "SELECT value FROM taste_vectors WHERE account_id=? AND key=?", account, entry.key).Scan(&raw)
			if err == sql.ErrNoRows {
				missing = append(missing, entry)
				continue
			}
			if err != nil {
				return err
			}
			if err := json.Unmarshal(raw, &entry.vector); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	batchSize := 16
	if s.captionModel != "" {
		batchSize = 4
	}
	for batch := range slices.Chunk(missing, batchSize) {
		if err := s.fill(ctx, account, batch); err != nil {
			return nil, err
		}
	}
	out := make([][]float64, len(order))
	var dimensions int
	for i, entry := range order {
		out[i] = entry.vector
		if dimensions == 0 {
			dimensions = len(entry.vector)
		}
		if len(entry.vector) != dimensions {
			return nil, errProvider
		}
	}
	return out, nil
}

func (s *service) fill(ctx context.Context, account int64, batch []*embedding) error {
	inputs := make([]string, 0, len(batch))
	for _, entry := range batch {
		text := truncate(strings.TrimSpace(entry.text()), 1200)
		if entry.media.ID != 0 {
			caption, err := s.caption(ctx, entry.media)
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
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_vectors VALUES (?, ?, ?)", account, entry.key, raw); err != nil {
				return err
			}
			entry.vector = vector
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
	if len(training) == 0 || len(candidates) == 0 {
		return scores, nil
	}
	all := append(slices.Clone(training), candidates...)
	vectors, err := s.vectors(ctx, account, all)
	if err != nil {
		return nil, err
	}
	centroid := make([]float64, len(vectors[0]))
	var total float64
	for i, item := range training {
		total += math.Abs(item.weight)
		for j, v := range vectors[i] {
			centroid[j] += v * item.weight
		}
	}
	for i, vector := range vectors[len(training):] {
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
