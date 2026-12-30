package learnt

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
)

type Embedder interface {
	Embed(context.Context, string, []string) ([][]float64, error)
}

// PhraseVectors are the embeddings of phrases or captions by their lower-case text, cached so each is
// embedded once. lost is why some have none, or "".
func (s *Service) PhraseVectors(ctx context.Context, account int64, phrases []string) (out map[string][]float32, lost string, err error) {
	out = map[string][]float32{}
	if s.Embedder == nil {
		return out, "no embedding model is set", nil
	}
	if len(phrases) == 0 {
		return out, "", nil
	}
	key := func(phrase string) string {
		return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{"phrase", s.model, phrase}, "\x00"))))
	}
	byKey := map[string]string{}
	for _, phrase := range phrases {
		byKey[key(strings.ToLower(phrase))] = strings.ToLower(phrase)
	}
	keys, _ := json.Marshal(slices.Collect(func(yield func(string) bool) {
		for k := range byKey {
			if !yield(k) {
				return
			}
		}
	}))
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT key,value FROM taste_vectors WHERE account_id=? AND key IN (SELECT value FROM json_each(?))", account, string(keys))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			var raw []byte
			if err := rows.Scan(&k, &raw); err != nil {
				return err
			}
			out[byKey[k]] = items.DecodeVector(raw)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, "", err
	}
	var missing []string
	for _, phrase := range byKey {
		if _, ok := out[phrase]; !ok {
			missing = append(missing, phrase)
		}
	}
	if len(missing) == 0 {
		return out, "", nil
	}
	slices.Sort(missing)
	vectors := make([][]float64, 0, len(missing))
	for batch := range slices.Chunk(missing, 64) {
		var chunk [][]float64
		embed := func(ctx context.Context) (err error) {
			chunk, err = s.Embed(ctx, s.model, batch)
			return err
		}
		if s.Background != nil {
			err = s.Background.Do(ctx, radiance.Embedding, s.model, embed)
		} else {
			err = embed(ctx)
		}
		if err != nil || len(chunk) != len(batch) {
			if ctx.Err() != nil {
				return nil, "", ctx.Err()
			}
			slog.Warn("Taste could not embed phrases", "account", account, "model", s.model, "error", err)
			return out, "the embedding model didn't answer", nil
		}
		vectors = append(vectors, chunk...)
	}
	return out, "", s.Store.Write(ctx, func(tx *sql.Tx) error {
		for i, phrase := range missing {
			unit := items.Unit(vectors[i])
			out[phrase] = unit
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_vectors VALUES (?,?,?)", account, key(phrase), items.EncodeVector(unit)); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM taste_vectors WHERE rowid IN (
			SELECT rowid FROM taste_vectors WHERE account_id=? ORDER BY rowid DESC LIMIT -1 OFFSET 2048)`, account)
		return err
	})
}
