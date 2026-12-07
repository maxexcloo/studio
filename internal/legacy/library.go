package legacy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/radiance"
)

// library imports the Library records of legacy's files, its people and its presets.
func (i *importer) library(ctx context.Context, hasPresets bool, files []library.Entry) ([]library.Entry, error) {
	more, err := i.people(ctx)
	if err != nil {
		return nil, fmt.Errorf("read legacy people: %w", err)
	}
	records := append(files, more...)
	if !i.dry {
		more, err = i.modelNames(ctx, files)
		if err != nil {
			return nil, fmt.Errorf("name legacy models: %w", err)
		}
		records = append(records, more...)
	}
	if hasPresets {
		more, err = i.presets(ctx, i.models)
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

type ranModel struct{ kind, profile, name string }

// modelNames gives each model value gallery rows name that has no Library record one, named after
// the legacy profile that ran it or, when legacy kept none, the profile name the row recorded.
// Without defaults, it only names the model; a record Studio holds stays as it is.
func (i *importer) modelNames(ctx context.Context, files []library.Entry) ([]library.Entry, error) {
	held := map[string]bool{}
	for _, e := range files {
		held[e.Kind+":"+e.ID] = true
	}
	if err := library.Migrate(ctx, i.db); err != nil {
		return nil, err
	}
	err := i.db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind='models'")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			held["models:"+id] = true
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	// These records only name what rows ran; access comes from live model records and policy, so
	// they never carry a profile's uncensored flag.
	var out []library.Entry
	for _, model := range slices.Sorted(maps.Keys(i.ran)) {
		r := i.ran[model]
		profile := i.profiles[r.profile]
		if name := first(profile.Name, r.name); name != "" && model != "" && !held["models:"+model] {
			data := map[string]string{"kind": r.kind}
			if r.profile != "" {
				data["legacyProfile"] = r.profile
			}
			body, _ := json.Marshal(data)
			out = append(out, library.Entry{Kind: "models", ID: model, Name: name, Description: profile.Description, Data: body})
		}
	}
	return out, nil
}

// libraryKey matches the hash key prune derives from library_items.
func libraryKey(owner int64, kind, id string) string { return fmt.Sprintf("%d:%s:%s", owner, kind, id) }

// hashedOwners maps the keys of legacy's per-account documents, the SHA-256 of each account's ID
// or nothing in single-user mode, to the account.
func (i *importer) hashedOwners() map[string]string {
	hashed := map[string]string{"": ""}
	for id := range i.owners {
		hash := sha256.Sum256([]byte(id))
		hashed[hex.EncodeToString(hash[:])] = id
	}
	return hashed
}

func (i *importer) people(ctx context.Context) ([]library.Entry, error) {
	hashed := i.hashedOwners()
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
			i.mismatch("people owner missing from accounts", name)
			continue
		}
		account, ok := i.owners[owner]
		if !ok {
			i.mismatch("people owner missing from accounts", name)
			continue
		}
		var doc struct {
			Characters []struct {
				ID, Name, Description string
				ReferenceIDs          []string
			}
		}
		if json.Unmarshal([]byte(raw), &doc) != nil {
			i.unreadable("record: people", "people", "legacy:")
			continue
		}
		for _, person := range doc.Characters {
			if person.ID == "" || person.Name == "" {
				i.mismatch("invalid person record", name)
				if person.ID != "" {
					i.missing("people", legacyID(person.ID))
				}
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
					i.mismatch("unresolved person reference", person.ID+": "+ref)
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
			i.mismatch("preset owner missing from accounts", id)
			continue
		}
		e, err := entry("presets", legacyID(id), id, []byte(raw))
		if err == nil {
			e.Data, err = bindPreset(e.Data, aliases)
		}
		if err != nil {
			i.unreadable("record: presets", "presets", legacyID(id))
			continue
		}
		e.Owner = account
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

// unreadable passes over a Library file or record legacy holds that Studio cannot read, keeping
// Studio's records of it, those under prefix, until it reads again.
func (i *importer) unreadable(what, kind, prefix string) {
	i.mismatch("invalid legacy Library "+what, prefix)
	i.missing(kind, prefix)
}

func (i *importer) fileEntries() ([]library.Entry, error) {
	source := i.source.root.FS()
	var records []library.Entry
	folders, err := fs.ReadDir(source, "workflows")
	if err := i.read(err, "profiles", "legacy:"); err != nil {
		return nil, err
	}
	versions, runs, err := i.historyEntries(source)
	if err != nil {
		return nil, err
	}
	i.versions = versions
	const meta = "workflows/.studio-meta.json"
	drafts := map[string]struct {
		AIDrafted bool
		EditedAt  string
	}{}
	if raw, err := fs.ReadFile(source, meta); err == nil {
		if json.Unmarshal(raw, &drafts) != nil {
			// Without it any profile may be an AI draft, so none makes a model this pass.
			i.mismatch("invalid legacy Library file: "+meta, "")
			drafts = nil
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	// A model takes its first profile's settings; any uncensored profile of it restricts it.
	seen := map[string]int{}
	var models []library.Entry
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
			// Its ID is in the profile, so every legacy profile stays.
			i.unreadable("record: profiles", "profiles", "legacy:")
			continue
		}
		records = append(records, profile)
		id := strings.TrimPrefix(profile.ID, "legacy:")
		i.profiles[id] = profile
		// A profile legacy kept no versions of dates from its last edit.
		at, err := time.Parse(time.RFC3339Nano, drafts[id].EditedAt)
		key := libraryKey(profile.Owner, profile.Kind, profile.ID)
		if err == nil && len(i.versions[key]) == 0 {
			i.versions[key] = []legacyVersion{{profile, at.UnixMilli()}}
			if model.ID != "" {
				runs[id] = []legacyVersion{{model, at.UnixMilli()}}
			}
		}
		if model.ID != "" {
			i.models[id] = model.ID
		}
		if model.ID == "" || drafts == nil || drafts[id].AIDrafted {
			continue
		}
		models = append(models, model)
		if n, ok := seen[model.ID]; ok {
			records[n].Uncensored = records[n].Uncensored || model.Uncensored
		} else {
			seen[model.ID] = len(records)
			records = append(records, model)
			// The model's versions are those of the profile that defines it.
			if len(runs[id]) > 0 {
				i.versions[libraryKey(model.Owner, model.Kind, model.ID)] = runs[id]
			}
		}
	}
	// A profile legacy removed keeps the model and name of the last version it kept.
	for _, list := range i.versions {
		last := list[len(list)-1].entry
		id := strings.TrimPrefix(last.ID, "legacy:")
		if _, ok := i.profiles[id]; last.Kind == "profiles" && !ok {
			i.profiles[id] = last
			if models := runs[id]; len(models) > 0 {
				i.models[id] = models[len(models)-1].entry.ID
			}
		}
	}
	more, err := i.guideEntries(source, models)
	if err != nil {
		return nil, err
	}
	records = append(records, more...)
	for _, collection := range []struct{ kind, path, key string }{
		{"styles", "prompt-styles.json", "styles"},
		{"templates", "templates.json", "templates"},
		{"shared-presets", "presets.json", "presets"},
	} {
		more, err := i.collectionFile(source, collection.kind, collection.path, collection.key)
		if err != nil {
			return nil, err
		}
		records = append(records, more...)
	}
	more, err = i.instructionEntries(source)
	if err != nil {
		return nil, err
	}
	records = append(records, more...)
	more, err = i.loraEntries(source)
	if err != nil {
		return nil, err
	}
	return append(records, more...), nil
}

// loraEntries reads legacy's LoRA catalogue into records keyed by Radiance's adapter name, the
// file without .safetensors, so they describe the adapters Radiance serves. They keep no legacy:
// prefix, so a LoRA legacy drops stays in Studio.
func (i *importer) loraEntries(source fs.FS) ([]library.Entry, error) {
	const name = "library/catalogue.json"
	raw, err := fs.ReadFile(source, name)
	if err != nil {
		return nil, i.read(err, "loras", "legacy:")
	}
	var doc struct {
		Entries map[string]struct {
			BaseModel, Description, File, Folder, Guidance, Negative, Note, Title string
			Families, Tags, Triggers                                              []string
			Hidden, Uncensored                                                    bool
			Links                                                                 struct{ CivitaiCom, CivitaiRed, HF string }
			Source                                                                struct {
				ModelID, VersionID int64
				Provider           string
			}
			Strength struct{ Default, Min, Max *float64 }
		}
	}
	if json.Unmarshal(raw, &doc) != nil {
		i.unreadable("file: "+name, "loras", "legacy:")
		return nil, nil
	}
	var records []library.Entry
	for _, key := range slices.Sorted(maps.Keys(doc.Entries)) {
		lora := doc.Entries[key]
		id, ok := strings.CutSuffix(lora.File, ".safetensors")
		if lora.Folder != "loras" || !ok {
			continue
		}
		data := map[string]any{}
		set := func(field string, value any, present bool) {
			if present {
				data[field] = value
			}
		}
		set("base", lora.BaseModel, lora.BaseModel != "")
		set("family", first(lora.Families...), len(lora.Families) == 1)
		set("guidance", lora.Guidance, lora.Guidance != "")
		set("hidden", true, lora.Hidden)
		set("negative", lora.Negative, lora.Negative != "")
		set("note", lora.Note, lora.Note != "")
		link := first(lora.Links.CivitaiCom, lora.Links.HF, lora.Links.CivitaiRed)
		set("source", link, link != "")
		if lora.Source.Provider == "civitai" && lora.Source.ModelID > 0 {
			data["modelId"], data["versionId"] = lora.Source.ModelID, lora.Source.VersionID
		}
		set("strength", lora.Strength.Default, lora.Strength.Default != nil)
		set("strengthRange", []*float64{lora.Strength.Min, lora.Strength.Max}, lora.Strength.Min != nil && lora.Strength.Max != nil)
		set("tags", lora.Tags, len(lora.Tags) > 0)
		set("triggers", lora.Triggers, len(lora.Triggers) > 0)
		body, err := json.Marshal(data)
		if err != nil {
			return nil, err
		}
		records = append(records, library.Entry{Kind: "loras", ID: id, Name: first(lora.Title, radiance.ModelName(id)),
			Description: lora.Description, Data: body, Uncensored: lora.Uncensored})
	}
	return records, nil
}

// guideEntries maps legacy's guide packs to guides, and binds each model to the pack its first bound
// profile resolves as legacy did: the profile's own binding, else its family's pack for its kind.
func (i *importer) guideEntries(source fs.FS, models []library.Entry) ([]library.Entry, error) {
	const name = "guides/prompting.json"
	body, err := fs.ReadFile(source, name)
	if err != nil {
		return nil, i.read(err, "guides", "legacy:")
	}
	var doc struct {
		Packs    map[string]json.RawMessage
		Families map[string]map[string]string
		Profiles map[string]json.RawMessage
	}
	var whole map[string]json.RawMessage
	if json.Unmarshal(body, &whole) != nil || (len(whole["packs"]) > 0 && json.Unmarshal(whole["packs"], &doc.Packs) != nil) {
		i.unreadable("file: "+name, "guides", "legacy:")
		return nil, nil
	}
	// A binding of another shape binds nothing.
	_ = json.Unmarshal(whole["families"], &doc.Families)
	_ = json.Unmarshal(whole["profiles"], &doc.Profiles)
	var records []library.Entry
	imported := map[string]bool{}
	for id, raw := range doc.Packs {
		e, err := guideEntry(id, raw)
		if errors.Is(err, errEmptyGuide) {
			i.note("empty legacy guide")
			continue
		}
		if err != nil {
			i.unreadable("record: guides", "guides", legacyID(id))
			continue
		}
		records = append(records, e)
		imported[id] = true
	}
	bound := map[string]bool{}
	for _, model := range models {
		var profile struct{ Kind, Family, LegacyProfile string }
		var binding struct{ Pack string }
		_ = json.Unmarshal(model.Data, &profile)
		_ = json.Unmarshal(doc.Profiles["custom:"+profile.LegacyProfile], &binding)
		pack := first(binding.Pack, doc.Families[first(profile.Family, "custom")][profile.Kind])
		if !imported[pack] || bound[model.ID] {
			continue
		}
		bound[model.ID] = true
		data, _ := json.Marshal(map[string]string{"guide": legacyID(pack), "model": model.ID})
		records = append(records, library.Entry{Kind: "guide-bindings", ID: model.ID, Name: model.Name, Data: data, Uncensored: true})
	}
	return records, nil
}

// errEmptyGuide is a legacy guide pack, or a version of one, that holds nothing.
var errEmptyGuide = errors.New("empty legacy guide")

// guideEntry maps a legacy guide pack to a guide whose instruction is the pack's guidance as text,
// as Studio's writers and Library editor read it. Legacy packs can contain administrator-authored
// material without flags. Legacy kept a pack as free-form JSON and read it as its compactGuide
// did: a text field is a string or a list of them, and an example of another shape is its JSON.
func guideEntry(id string, raw []byte) (library.Entry, error) {
	var pack map[string]json.RawMessage
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &pack); err != nil {
			return library.Entry{}, err
		}
	}
	if len(pack) == 0 {
		return library.Entry{}, errEmptyGuide
	}
	var parts []string
	add := func(heading string, lines []string) {
		lines = slices.DeleteFunc(lines, func(line string) bool { return strings.TrimSpace(line) == "" })
		if len(lines) == 0 {
			return
		}
		if heading != "" {
			parts = append(parts, heading+":\n- "+strings.Join(lines, "\n- "))
			return
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	// guidance adds a pack's or a named mode's lists and examples.
	guidance := func(name string, fields map[string]json.RawMessage) {
		for _, list := range []string{"patterns", "rules", "pitfalls"} {
			heading := strings.ToUpper(list[:1]) + list[1:]
			if name != "" {
				heading = name + " " + list
			}
			add(heading, texts(fields[list]))
		}
		for _, example := range [][2]string{{"Example", "example"}, {"Example from a pinned frame", "frame_example"},
			{"Example with references", "reference_example"}} {
			if text := asText(fields[example[1]]); strings.TrimSpace(text) != "" {
				parts = append(parts, example[0]+":\n"+text)
			}
		}
	}
	add("", slices.Concat(texts(pack["instruction"]), texts(pack["text"]), texts(pack["summary"])))
	guidance("", pack)
	var modes map[string]json.RawMessage
	var defaultMode string
	_ = json.Unmarshal(pack["modes"], &modes)
	_ = json.Unmarshal(pack["default_mode"], &defaultMode)
	// The default mode leads, then the others by name.
	keys := slices.Sorted(maps.Keys(modes))
	if i := slices.Index(keys, defaultMode); i > 0 {
		keys = append([]string{defaultMode}, slices.Delete(keys, i, i+1)...)
	}
	for _, key := range keys {
		var m map[string]json.RawMessage
		if json.Unmarshal(modes[key], &m) != nil {
			continue
		}
		name := first(strings.Join(texts(m["name"]), " "), key)
		add("", []string{strings.TrimSpace(name + " mode. " + strings.Join(texts(m["summary"]), " "))})
		guidance(name, m)
	}
	add("Settings", settings(pack["sampling"]))
	e, err := entry("guides", legacyID(id), id, raw)
	if err != nil {
		return e, err
	}
	e.Data, _ = json.Marshal(map[string]string{"instruction": strings.Join(parts, "\n\n")})
	e.Uncensored = true
	return e, nil
}

// texts reads a legacy guide field that is a string or a list, keeping the strings.
func texts(raw json.RawMessage) []string {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		return []string{one}
	}
	var list []any
	_ = json.Unmarshal(raw, &list)
	var out []string
	for _, item := range list {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// asText is a legacy guide value as text: a string as it is, anything else as its JSON.
func asText(raw json.RawMessage) string {
	var s string
	if len(raw) == 0 || json.Unmarshal(raw, &s) == nil {
		return s
	}
	var b bytes.Buffer
	_ = json.Compact(&b, raw)
	return b.String()
}

// settings reads a legacy guide's sampling: a list of notes, or the settings an AI draft gave by name.
func settings(raw json.RawMessage) []string {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return texts(raw)
	}
	var lines []string
	for _, key := range slices.Sorted(maps.Keys(fields)) {
		lines = append(lines, key+": "+asText(fields[key]))
	}
	return lines
}

func (i *importer) collectionFile(source fs.FS, kind, name, key string) ([]library.Entry, error) {
	raw, err := fs.ReadFile(source, name)
	if err != nil {
		return nil, i.read(err, kind, "legacy:")
	}
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) != nil {
		var doc map[string]json.RawMessage
		if json.Unmarshal(raw, &doc) != nil || json.Unmarshal(doc[key], &list) != nil {
			i.unreadable("file: "+name, kind, "legacy:")
			return nil, nil
		}
	}
	var out []library.Entry
	for n, data := range list {
		e, err := collectionEntry(kind, n, data)
		if err != nil {
			i.unreadable("record: "+kind, kind, first(e.ID, "legacy:"))
			continue
		}
		out = append(out, e)
	}
	return out, nil
}

// collectionEntry maps the nth record of a legacy collection file; an unreadable record keeps
// its ID when it has one.
func collectionEntry(kind string, n int, data json.RawMessage) (library.Entry, error) {
	var ref struct{ ID, Kind string }
	if err := json.Unmarshal(data, &ref); err != nil {
		return library.Entry{}, err
	}
	id := first(ref.ID, strconv.Itoa(n+1))
	prefix := ""
	if ref.Kind != "" {
		prefix = ref.Kind + ":"
	}
	e, err := entry(kind, legacyID(prefix+id), id, data)
	if err == nil && kind == "styles" && ref.Kind == "change" {
		e.Data, err = withChangeGroup(e.Data, changeGroups[id])
	}
	e.ID = legacyID(prefix + id)
	return e, err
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
