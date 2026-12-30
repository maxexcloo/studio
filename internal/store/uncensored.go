package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/store/database"
	"modernc.org/sqlite"
)

// familyDigest is the start of the SHA-256 of the merge family whose models are uncensored, kept
// out of the source as Studio's safety words are, and familyLetters how long its name is.
var familyDigest = [8]byte{0x85, 0xc4, 0x4f, 0xae, 0x42, 0x40, 0x2a, 0x57}

const familyLetters = 6

// NamedUncensored reports whether a model's ID, local or cloud, says it is uncensored: it holds a
// word people name such models by, or one that starts with the merge family's name.
func NamedUncensored(model string) bool {
	return namedUncensored(model, familyDigest)
}

func namedUncensored(model string, family [8]byte) bool {
	model = strings.ToLower(model)
	for _, word := range []string{"abliterated", "heretic", "uncensored"} {
		if strings.Contains(model, word) {
			return true
		}
	}
	for _, word := range strings.FieldsFunc(model, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len(word) < familyLetters {
			continue
		}
		if sum := sha256.Sum256([]byte(word[:familyLetters])); [8]byte(sum[:8]) == family {
			return true
		}
	}
	return false
}

// named_uncensored(id) is NamedUncensored for queries.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("named_uncensored", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		id, _ := args[0].(string)
		return NamedUncensored(id), nil
	})
}

// Restricted are the models only an account with Uncensored Models may see and use: those marked by
// hand in Library and those whose names say so. A nil one restricts nothing.
type Restricted struct{ marked map[string]bool }

// Has reports whether a model is restricted.
func (r *Restricted) Has(model string) bool {
	return r != nil && (r.marked[model] || NamedUncensored(model))
}

// RestrictedModels reads the restricted models, to check several at once.
func (s *Store) RestrictedModels(ctx context.Context) (*Restricted, error) {
	rows, err := s.ReadDB.QueryContext(ctx, "SELECT model FROM restricted_models")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	marked := map[string]bool{}
	for rows.Next() {
		var model string
		if err := rows.Scan(&model); err != nil {
			return nil, err
		}
		marked[model] = true
	}
	return &Restricted{marked}, rows.Err()
}

// RestrictedModel reports whether one model is restricted, as Restricted.Has does.
func (s *Store) RestrictedModel(ctx context.Context, model string) (bool, error) {
	if NamedUncensored(model) {
		return true, nil
	}
	var marked bool
	err := s.ReadDB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM restricted_models WHERE model=?)", model).Scan(&marked)
	return marked, err
}

// UncensoredVersions is the uncensored version each model's Library record names, by the model, for
// an account that prefers them (WorkOverrides.PreferUncensored) and may use them. It is nil for any other, and
// leaves out versions turned off. Whether one can run is its caller's to check.
func (s *Store) UncensoredVersions(ctx context.Context, a Account) (map[string]string, error) {
	if !a.Access.Features["uncensoredModels"] {
		return nil, nil
	}
	prefs, err := s.Preferences(ctx, a.ID)
	if err != nil || !prefs.prefersUncensored() {
		return nil, err
	}
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT m.id,m.data->>'$.uncensoredVersion' FROM library_items m
		WHERE m.owner_id=0 AND m.kind='models' AND m.data->>'$.uncensoredVersion'<>'' AND NOT EXISTS (SELECT 1 FROM library_items v
			WHERE v.owner_id=0 AND v.kind='models' AND v.id=m.data->>'$.uncensoredVersion' AND v.data->>'$.enabled'=0)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	versions := map[string]string{}
	for rows.Next() {
		var model, version string
		if err := rows.Scan(&model, &version); err != nil {
			return nil, err
		}
		versions[model] = version
	}
	return versions, rows.Err()
}

// DreamModel is a model's Library record as Dream reads it. On is its Use in Dream, nil where the
// record leaves it to Studio: a local model joins Dream then, and a cloud one doesn't.
type DreamModel struct {
	ID, Kind string
	On       *bool
}

// DreamModels are Library's records of the models that aren't turned off.
func (s *Store) DreamModels(ctx context.Context) ([]DreamModel, error) {
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT id,coalesce(data->>'$.kind',''),iif(json_type(data,'$.dream') IN ('true','false'),data->>'$.dream',NULL)
		FROM library_items WHERE owner_id=0 AND kind='models' AND coalesce(data->>'$.enabled',1)<>0 ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (m DreamModel, err error) { return m, rows.Scan(&m.ID, &m.Kind, &m.On) })
}
