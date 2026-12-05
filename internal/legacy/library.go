package legacy

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/library"
)

func (i *importer) library(ctx context.Context, hasPresets bool) ([]library.Entry, error) {
	records, err := i.fileEntries()
	if err != nil {
		return nil, fmt.Errorf("read legacy Library files: %w", err)
	}
	more, err := i.people(ctx)
	if err != nil {
		return nil, fmt.Errorf("read legacy people: %w", err)
	}
	records = append(records, more...)
	aliases := map[string]string{}
	for _, e := range records {
		if e.Kind != "models" {
			continue
		}
		var model struct {
			LegacyProfile string `json:"legacyProfile"`
		}
		_ = json.Unmarshal(e.Data, &model)
		if model.LegacyProfile != "" {
			aliases[model.LegacyProfile] = e.ID
		}
	}
	if hasPresets {
		more, err = i.presets(ctx, aliases)
		if err != nil {
			return nil, fmt.Errorf("read legacy presets: %w", err)
		}
		records = append(records, more...)
	} else {
		i.missing("presets", "legacy:")
	}
	i.stats.Library = len(records)
	if i.dry {
		return records, nil
	}
	var changed []library.Entry
	for _, e := range records {
		if i.changed("library", libraryKey(e.Owner, e.Kind, e.ID), rowHash(e.Name, e.Description, string(e.Data), e.Uncensored)) {
			changed = append(changed, e)
		}
	}
	for start := 0; start < len(changed); start += writeBatch {
		if err := library.Import(ctx, i.db, changed[start:min(start+writeBatch, len(changed))]); err != nil {
			return nil, err
		}
	}
	return records, nil
}

// libraryKey matches the hash key prune derives from library_items.
func libraryKey(owner int64, kind, id string) string { return fmt.Sprintf("%d:%s:%s", owner, kind, id) }

func (i *importer) people(ctx context.Context) ([]library.Entry, error) {
	hashed := map[string]string{"": ""}
	for id := range i.owners {
		hash := sha256.Sum256([]byte(id))
		hashed[hex.EncodeToString(hash[:])] = id
	}
	rows, err := i.source.db.QueryContext(ctx, "SELECT name,value FROM studio_documents WHERE name LIKE 'characters:%' ORDER BY name")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var entries []library.Entry
	for rows.Next() {
		var name, raw string
		if err := rows.Scan(&name, &raw); err != nil {
			return nil, err
		}
		owner, ok := hashed[strings.TrimPrefix(name, "characters:")]
		if !ok {
			i.mismatch("people owner missing from accounts")
			continue
		}
		account, ok := i.owners[owner]
		if !ok {
			i.mismatch("people owner missing from accounts")
			continue
		}
		var doc struct {
			Characters []struct {
				ID, Name, Description string
				ReferenceIDs          []string
			}
		}
		if err := json.Unmarshal([]byte(raw), &doc); err != nil {
			return nil, err
		}
		for _, person := range doc.Characters {
			if person.ID == "" || person.Name == "" {
				i.mismatch("invalid person record")
				continue
			}
			data := struct {
				ReferenceIDs []int64  `json:"referenceIds"`
				Unresolved   []string `json:"legacyReferenceIds,omitempty"`
			}{ReferenceIDs: []int64{}}
			for _, ref := range person.ReferenceIDs {
				if id := i.reference(owner, ref); id != 0 {
					data.ReferenceIDs = append(data.ReferenceIDs, id)
				} else {
					data.Unresolved = append(data.Unresolved, ref)
					i.mismatch("unresolved person reference")
				}
			}
			body, _ := json.Marshal(data)
			entries = append(entries, library.Entry{Owner: account, Kind: "people", ID: legacyID(person.ID), Name: person.Name, Description: person.Description, Data: body})
		}
	}
	return entries, rows.Err()
}

func (i *importer) reference(owner, ref string) int64 {
	if b, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(ref, "gallery:")); err == nil && strings.HasPrefix(ref, "gallery:") {
		return i.keys[itemRef{owner, string(b)}]
	}
	return i.items[itemRef{owner, ref}]
}

func (i *importer) presets(ctx context.Context, aliases map[string]string) ([]library.Entry, error) {
	rows, err := i.source.db.QueryContext(ctx, "SELECT id,owner_id,record FROM studio_user_presets ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var entries []library.Entry
	for rows.Next() {
		var id, owner, raw string
		if err := rows.Scan(&id, &owner, &raw); err != nil {
			return nil, err
		}
		account, ok := i.owners[owner]
		if !ok {
			i.mismatch("preset owner missing from accounts")
			continue
		}
		e, err := entry("presets", legacyID(id), id, []byte(raw))
		if err != nil {
			return nil, err
		}
		e.Owner = account
		e.Data, err = bindPreset(e.Data, aliases)
		if err != nil {
			return nil, err
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

func legacyID(id string) string { return "legacy:" + id }

func entry(kind, id, fallback string, raw []byte) (library.Entry, error) {
	var fields struct {
		Name, Label, Title, Description string
		Uncensored                      bool
	}
	if err := json.Unmarshal(raw, &fields); err != nil {
		return library.Entry{}, err
	}
	return library.Entry{Kind: kind, ID: id, Name: first(fields.Name, fields.Label, fields.Title, fallback),
		Description: fields.Description, Data: raw, Uncensored: fields.Uncensored}, nil
}

// missing notes a Library source legacy lacks, which leaves Studio's records of it unknown
// rather than deleted, so prune keeps them.
func (i *importer) missing(kind, prefix string) {
	i.unknown = append(i.unknown, [2]string{kind, prefix})
}

// read passes on the error of reading a Library source, noting the source as missing.
func (i *importer) read(err error, kind, prefix string) error {
	if errors.Is(err, fs.ErrNotExist) {
		i.missing(kind, prefix)
		return nil
	}
	return err
}

func (i *importer) fileEntries() ([]library.Entry, error) {
	source := i.source.root.FS()
	var records []library.Entry
	folders, err := fs.ReadDir(source, "workflows")
	if errors.Is(err, fs.ErrNotExist) {
		i.missing("profiles", "legacy:")
	} else if err != nil {
		return nil, err
	}
	drafts := map[string]struct{ AIDrafted bool }{}
	if raw, err := fs.ReadFile(source, "workflows/.studio-meta.json"); err == nil {
		if err := json.Unmarshal(raw, &drafts); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	// A model takes its first profile's settings; any uncensored profile of it restricts it.
	seen := map[string]int{}
	for _, file := range folders {
		if file.IsDir() || !strings.HasSuffix(file.Name(), ".json") || strings.HasPrefix(file.Name(), ".") {
			continue
		}
		raw, err := fs.ReadFile(source, path.Join("workflows", file.Name()))
		if err != nil {
			return nil, err
		}
		profile, model, err := profileEntries(file.Name(), raw)
		if err != nil {
			return nil, err
		}
		if profile.ID == "" {
			continue
		}
		records = append(records, profile)
		if model.ID == "" || drafts[strings.TrimPrefix(profile.ID, "legacy:")].AIDrafted {
			continue
		}
		if n, ok := seen[model.ID]; ok {
			records[n].Uncensored = records[n].Uncensored || model.Uncensored
		} else {
			seen[model.ID] = len(records)
			records = append(records, model)
		}
	}
	more, err := guideEntries(source)
	if err := i.read(err, "guides", "legacy:"); err != nil {
		return nil, err
	}
	records = append(records, more...)
	for _, collection := range []struct{ kind, path, key string }{
		{"styles", "prompt-styles.json", "styles"},
		{"templates", "templates.json", "templates"},
		{"shared-presets", "presets.json", "presets"},
	} {
		more, err := collectionFile(source, collection.kind, collection.path, collection.key)
		if err := i.read(err, collection.kind, "legacy:"); err != nil {
			return nil, err
		}
		records = append(records, more...)
	}
	more, err = instructionEntries(source)
	if err := i.read(err, "templates", "legacy:instruction:"); err != nil {
		return nil, err
	}
	return append(records, more...), nil
}

func guideEntries(source fs.FS) ([]library.Entry, error) {
	body, err := fs.ReadFile(source, "guides/prompting.json")
	if err != nil {
		return nil, err
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, err
	}
	var packs map[string]json.RawMessage
	if raw := doc["packs"]; len(raw) > 0 {
		if err := json.Unmarshal(raw, &packs); err != nil {
			return nil, err
		}
	}
	var records []library.Entry
	for id, raw := range packs {
		e, err := entry("guides", legacyID(id), id, raw)
		if err != nil {
			return nil, err
		}
		// Legacy guide packs can contain administrator-authored material without flags.
		e.Uncensored = true
		records = append(records, e)
	}
	delete(doc, "packs")
	delete(doc, "meta")
	if len(doc) > 0 {
		raw, err := json.Marshal(doc)
		if err != nil {
			return nil, err
		}
		records = append(records, library.Entry{Kind: "guides", ID: "legacy:_bindings", Name: "Legacy Guide Bindings", Data: raw, Uncensored: true})
	}
	return records, nil
}

func collectionFile(source fs.FS, kind, name, key string) ([]library.Entry, error) {
	raw, err := fs.ReadFile(source, name)
	if err != nil {
		return nil, err
	}
	var list []json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		var doc map[string][]json.RawMessage
		if err := json.Unmarshal(raw, &doc); err != nil {
			var obj map[string]json.RawMessage
			if err := json.Unmarshal(raw, &obj); err != nil {
				return nil, err
			}
			if err := json.Unmarshal(obj[key], &list); err != nil {
				return nil, err
			}
		} else {
			list = doc[key]
		}
	}
	var out []library.Entry
	for n, data := range list {
		var ref struct{ ID, Kind string }
		if err := json.Unmarshal(data, &ref); err != nil {
			return nil, err
		}
		id := first(ref.ID, strconv.Itoa(n+1))
		prefix := ""
		if ref.Kind != "" {
			prefix = ref.Kind + ":"
		}
		if kind == "styles" && ref.Kind == "change" {
			if data, err = withChangeGroup(data, changeGroups[id]); err != nil {
				return nil, err
			}
		}
		e, err := entry(kind, legacyID(prefix+id), id, data)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}

// changeGroups is legacy's changeTemplateGroups (backend/prompting/assistant-presets.ts): legacy
// grouped change templates by ID rather than storing the group on the style.
var changeGroups = map[string]library.StyleGroup{
	"add-prop": library.GroupOutfit, "closer-shot": library.GroupReframe, "expression": library.GroupPose,
	"hairstyle": library.GroupOutfit, "new-action": library.GroupPose, "new-angle": library.GroupReframe,
	"new-outfit-and-place": library.GroupOutfit, "new-pose": library.GroupPose, "new-setting": library.GroupOutfit,
	"new-visual-treatment": library.GroupStyle, "photographic-realism": library.GroupStyle,
	"relight": library.GroupLighting, "remove-distraction": library.GroupCleanUp, "repair-detail": library.GroupCleanUp,
	"revealing-restyle": library.GroupOutfit, "sensual-outfit": library.GroupOutfit, "sensual-restyle": library.GroupOutfit,
	"simple-background": library.GroupCleanUp, "time-season-weather": library.GroupLighting, "undress": library.GroupOutfit,
	"wardrobe-swap": library.GroupOutfit, "wider": library.GroupReframe,
}

// withChangeGroup sets a legacy change style's group unless it already names one.
func withChangeGroup(data json.RawMessage, group library.StyleGroup) (json.RawMessage, error) {
	if group == "" {
		return data, nil
	}
	var style map[string]json.RawMessage
	if err := json.Unmarshal(data, &style); err != nil {
		return nil, err
	}
	if _, set := style["group"]; set {
		return data, nil
	}
	raw, err := json.Marshal(group)
	if err != nil {
		return nil, err
	}
	style["group"] = raw
	return json.Marshal(style)
}

func bindPreset(raw json.RawMessage, aliases map[string]string) (json.RawMessage, error) {
	var item map[string]json.RawMessage
	if err := json.Unmarshal(raw, &item); err != nil {
		return nil, err
	}
	var current string
	_ = json.Unmarshal(item["model"], &current)
	if current != "" {
		return raw, nil
	}
	var input struct{ ProfileID, Model string }
	_ = json.Unmarshal(item["input"], &input)
	model := first(aliases[input.ProfileID], input.Model, input.ProfileID)
	if model == "" {
		return raw, nil
	}
	item["model"], _ = json.Marshal(model)
	return json.Marshal(item)
}
