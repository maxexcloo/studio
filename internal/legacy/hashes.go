package legacy

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"maps"
	"slices"
	"strings"
)

// mapping prefixes every row hash. A hash with another prefix but the same digest is a row legacy
// has not changed under an older mapping: gallery rows then take only the fields the mapping
// added, keeping Studio's edits, and other rows, whose digest covers what they map to, keep them all.
const mapping = "v2:"

func rowHash(values ...any) string {
	data, _ := json.Marshal(values)
	sum := sha256.Sum256(data)
	return mapping + hex.EncodeToString(sum[:])
}

// remapped reports whether old hashed the same legacy row as hash under an older mapping.
func remapped(old, hash string) bool {
	_, digest, _ := strings.Cut(hash, ":")
	_, previous, ok := strings.Cut(old, ":")
	return ok && old != hash && previous == digest
}

type hashKey struct{ kind, key string }

// changed reports whether legacy changed a row since Studio last applied it, and queues its
// new hash. Studio's own edits to a row stand until legacy changes it.
func (i *importer) changed(kind, key, hash string) bool {
	k := hashKey{kind, key}
	if i.hashes[k] == hash {
		return false
	}
	i.hashed[k] = hash
	return !remapped(i.hashes[k], hash)
}

func (i *importer) loadHashes(ctx context.Context) error {
	i.hashes, i.hashed = map[hashKey]string{}, map[hashKey]string{}
	return i.db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind,key,hash FROM legacy_hashes")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k hashKey
			var hash string
			if err := rows.Scan(&k.kind, &k.key, &hash); err != nil {
				return err
			}
			i.hashes[k] = hash
		}
		return rows.Err()
	})
}

// saveHashes records the rows this pass applied; a failed pass applies them again.
func (i *importer) saveHashes(ctx context.Context) error {
	keys := slices.Collect(maps.Keys(i.hashed))
	return i.writeBatches(ctx, len(keys), func(tx *sql.Tx, n int) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO legacy_hashes VALUES (?,?,?)
			ON CONFLICT(kind,key) DO UPDATE SET hash=excluded.hash`, keys[n].kind, keys[n].key, i.hashed[keys[n]])
		return err
	})
}
