package legacy

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/library"
)

// legacyVersion is a version legacy kept of a Library record, and when it was saved.
type legacyVersion struct {
	entry library.Entry
	at    int64
}

// libraryHistory gives the Library records legacy kept versions of those versions, numbered
// before Studio's own, once per record.
func (i *importer) libraryHistory(ctx context.Context) error {
	if len(i.versions) == 0 {
		return nil
	}
	if err := library.Migrate(ctx, i.db); err != nil {
		return err
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		for _, list := range i.versions {
			if err := prependVersions(ctx, tx, list); err != nil {
				return err
			}
		}
		return nil
	})
}

// prependVersions numbers legacy's versions of a record before Studio's. Studio's first version,
// which a pass imported, stands for the last legacy version it matches and takes its time, so a
// record whose first version has the time of legacy's first is done.
func prependVersions(ctx context.Context, tx *sql.Tx, list []legacyVersion) error {
	e := list[0].entry
	var held library.Entry
	var data string
	var savedAt int64
	err := tx.QueryRowContext(ctx, `SELECT name,description,data,uncensored,version,saved_at FROM library_item_versions
		WHERE owner_id=? AND kind=? AND id=? ORDER BY version LIMIT 1`, e.Owner, e.Kind, e.ID).
		Scan(&held.Name, &held.Description, &data, &held.Uncensored, &held.Version, &savedAt)
	if errors.Is(err, sql.ErrNoRows) || err == nil && savedAt == list[0].at {
		return nil
	}
	if err != nil {
		return err
	}
	held.Data = json.RawMessage(data)
	earlier := list
	for k := len(list) - 1; k >= 0; k-- {
		if same(list[k].entry, held) {
			earlier = list[:k]
			if _, err := tx.ExecContext(ctx, `UPDATE library_item_versions SET saved_at=?
				WHERE owner_id=? AND kind=? AND id=? AND version=?`, list[k].at, e.Owner, e.Kind, e.ID, held.Version); err != nil {
				return err
			}
			break
		}
	}
	if len(earlier) == 0 {
		return nil
	}
	// Negating first keeps each shifted version clear of the ones not yet moved.
	for _, shift := range []int{len(earlier), 0} {
		if _, err := tx.ExecContext(ctx, "UPDATE library_item_versions SET version=-(version+?) WHERE owner_id=? AND kind=? AND id=?",
			shift, e.Owner, e.Kind, e.ID); err != nil {
			return err
		}
	}
	for n, v := range earlier {
		if _, err := tx.ExecContext(ctx, "INSERT INTO library_item_versions VALUES (?,?,?,?,?,?,?,?,?)", v.entry.Owner, v.entry.Kind,
			v.entry.ID, v.entry.Name, v.entry.Description, string(v.entry.Data), v.entry.Uncensored, n+1, v.at); err != nil {
			return err
		}
	}
	// OR IGNORE carries into the version trigger, whose row the shift already holds.
	_, err = tx.ExecContext(ctx, "UPDATE OR IGNORE library_items SET version=version+? WHERE owner_id=? AND kind=? AND id=?",
		len(earlier), e.Owner, e.Kind, e.ID)
	return err
}

// same reports whether two versions of a record hold the same thing, however legacy spaced its JSON.
func same(a, b library.Entry) bool {
	var x, y bytes.Buffer
	return a.Name == b.Name && a.Description == b.Description && a.Uncensored == b.Uncensored &&
		json.Compact(&x, a.Data) == nil && json.Compact(&y, b.Data) == nil && bytes.Equal(x.Bytes(), y.Bytes())
}

// historyEntries reads the versions legacy kept of its guides, profiles, instructions and styles,
// oldest first, by record, and of the model each profile version ran, by profile ID. A version the
// same as the one before it, such as an approval, is one version. Legacy's guide bindings map to
// records of another shape, so their versions stay behind.
func (i *importer) historyEntries(source fs.FS) (versions, models map[string][]legacyVersion, err error) {
	versions, models = map[string][]legacyVersion{}, map[string][]legacyVersion{}
	add := func(to map[string][]legacyVersion, key string, e library.Entry, at int64) {
		list := to[key]
		if len(list) == 0 || !same(list[len(list)-1].entry, e) {
			to[key] = append(list, legacyVersion{e, at})
		}
	}
	parse := func(at, key string) (int64, bool) {
		t, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			i.mismatch("invalid legacy Library version", key)
		}
		return t.UnixMilli(), err == nil
	}
	for _, kind := range []string{"guides", "profiles", "prompt-instructions"} {
		dirs, err := fs.ReadDir(source, path.Join("history", kind))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		for _, dir := range dirs {
			if !dir.IsDir() || strings.HasPrefix(dir.Name(), "_") || strings.HasPrefix(dir.Name(), ".") {
				continue
			}
			files, err := numbered(source, path.Join("history", kind, dir.Name()))
			if err != nil {
				return nil, nil, err
			}
			for _, raw := range files {
				var v struct {
					At, Text string
					Pack     json.RawMessage
				}
				err := json.Unmarshal(raw, &v)
				var e, model library.Entry
				if err == nil {
					switch kind {
					case "guides":
						e, err = guideEntry(dir.Name(), v.Pack)
					case "profiles":
						e, model, err = profileEntries(dir.Name()+".json", []byte(v.Text))
					default:
						e = instructionEntry(dir.Name(), v.Text)
					}
				}
				if errors.Is(err, errEmptyGuide) {
					i.note("empty legacy guide version")
					continue
				}
				if err != nil {
					i.mismatch("invalid legacy Library version", path.Join("history", kind, dir.Name()))
					continue
				}
				key := libraryKey(e.Owner, e.Kind, e.ID)
				if at, ok := parse(v.At, key); ok {
					add(versions, key, e, at)
					if model.ID != "" {
						add(models, dir.Name(), model, at)
					}
				}
			}
		}
	}
	files, err := numbered(source, "history/prompt-styles")
	if err != nil {
		return nil, nil, err
	}
	for _, raw := range files {
		var v struct {
			At     string
			Styles []json.RawMessage
		}
		if json.Unmarshal(raw, &v) != nil {
			i.mismatch("invalid legacy Library version", "history/prompt-styles")
			continue
		}
		for n, style := range v.Styles {
			e, err := collectionEntry("styles", n, style)
			if err != nil {
				i.mismatch("invalid legacy Library version", "history/prompt-styles")
				continue
			}
			key := libraryKey(e.Owner, e.Kind, e.ID)
			if at, ok := parse(v.At, key); ok {
				add(versions, key, e, at)
			}
		}
	}
	return versions, models, nil
}

// numbered reads the versions in a legacy history folder, <n>.json, in order.
func numbered(source fs.FS, dir string) ([][]byte, error) {
	files, err := fs.ReadDir(source, dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var numbers []int
	for _, file := range files {
		n, err := strconv.Atoi(strings.TrimSuffix(file.Name(), ".json"))
		if err == nil && !file.IsDir() && strings.HasSuffix(file.Name(), ".json") {
			numbers = append(numbers, n)
		}
	}
	slices.Sort(numbers)
	out := make([][]byte, 0, len(numbers))
	for _, n := range numbers {
		raw, err := fs.ReadFile(source, path.Join(dir, strconv.Itoa(n)+".json"))
		if err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, nil
}
