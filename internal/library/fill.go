package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Filled is a LoRA record with its empty fields filled in, and which fields were filled: Found
// from the source's metadata or the file's own header, Suggested where Studio or its text model
// worked them out.
// The record's data keeps each under "filled" with the value given, so a field whose value differs
// since was set by a person.
type Filled struct {
	Entry     Entry    `json:"entry"`
	Found     []string `json:"found"`
	Suggested []string `json:"suggested"`
}

// headerBases are the Civitai/Radiance base models a safetensors header's training metadata points
// to, by words its ss_base_model_version, modelspec.architecture or ss_sd_model_name hold; the
// first whose words all appear decides, and only a base some card takes is offered.
var headerBases = []struct {
	words []string
	base  string
}{
	{[]string{"flux", "2", "klein"}, "Flux.2 Klein"},
	{[]string{"flux.2", "klein"}, "Flux.2 Klein"},
	{[]string{"flux2", "klein"}, "Flux.2 Klein"},
	{[]string{"flux", "2"}, "Flux.2 D"},
	{[]string{"flux.2"}, "Flux.2 D"},
	{[]string{"flux2"}, "Flux.2 D"},
	{[]string{"flux", "schnell"}, "Flux.1 S"},
	{[]string{"flux"}, "Flux.1 D"},
	{[]string{"qwen", "image"}, "Qwen-Image"},
	{[]string{"qwen"}, "Qwen-Image"},
	{[]string{"wan", "2.2"}, "Wan 2.2"},
	{[]string{"wan", "2.1"}, "Wan 2.1"},
	{[]string{"ltx", "2"}, "LTX-2"},
	{[]string{"ltxv", "2"}, "LTX-2"},
	{[]string{"ltxv2"}, "LTX-2"},
	{[]string{"ltx"}, "LTX-Video"},
	{[]string{"minimax", "h3", "image"}, "MiniMax H3 Image"},
	{[]string{"minimax", "h3"}, "MiniMax H3"},
	{[]string{"fasth3"}, "MiniMax H3"},
	{[]string{"z", "image"}, "Z-Image"},
	{[]string{"zimage"}, "Z-Image"},
	{[]string{"moss"}, "MOSS"},
	{[]string{"chroma"}, "Chroma"},
	{[]string{"hidream"}, "HiDream"},
	{[]string{"sana"}, "Sana"},
	{[]string{"noobai"}, "NoobAI"},
	{[]string{"pony"}, "Pony"},
	{[]string{"illustrious"}, "Illustrious"},
	{[]string{"sd", "3.5"}, "SD 3.5"},
	{[]string{"xl"}, "SDXL 1.0"},
	{[]string{"sd", "v1"}, "SD 1.5"},
	{[]string{"diffusion", "v1"}, "SD 1.5"},
}

// fillLora fills in a LoRA record's empty fields from its file's metadata (what Civitai said of
// it) and the file's own safetensors header, then the base model and family the cards take. The
// record isn't saved.
func (l library) fillLora(ctx context.Context, e Entry) (Filled, error) {
	listing, err := l.Agent.List(ctx)
	if err != nil {
		return Filled{}, err
	}
	name := e.ID + ".safetensors"
	var source *Source
	for _, f := range listing.Files {
		if f.Directory == "loras" && f.Name == name {
			source = sourceOf(f.Metadata)
		}
	}
	header, err := l.Agent.Header(ctx, "loras", name)
	if err != nil {
		return Filled{}, err
	}
	bases, err := l.loraBases(ctx)
	if err != nil {
		return Filled{}, err
	}
	data := map[string]any{}
	_ = json.Unmarshal(e.Data, &data)
	out := Filled{Found: []string{}, Suggested: []string{}}
	empty := func(key string) bool {
		v, ok := data[key]
		list, isList := v.([]any)
		return !ok || v == "" || v == nil || isList && len(list) == 0
	}
	marks, _ := data["filled"].(map[string]any)
	if marks == nil {
		marks = map[string]any{}
	}
	mark := func(key string, value any, found bool) {
		by := "suggested"
		if found {
			by = "found"
			out.Found = append(out.Found, key)
		} else {
			out.Suggested = append(out.Suggested, key)
		}
		marks[key] = map[string]any{"by": by, "value": value}
	}
	set := func(key string, value any, found bool) {
		data[key] = value
		mark(key, value, found)
	}
	if source == nil {
		source = &Source{}
	}
	if title := firstOf(source.Name, header["modelspec.title"], header["ss_output_name"]); title != "" && (e.Name == "" || e.Name == radiance.ModelName(e.ID)) {
		e.Name = title
		mark("name", title, true)
	}
	if description := firstOf(source.Description, header["modelspec.description"]); description != "" && e.Description == "" {
		e.Description = description
		mark("description", description, true)
	}
	if empty("triggers") {
		words := source.TriggerWords
		if len(words) == 0 {
			words = splitWords(header["modelspec.trigger_phrase"])
		}
		if len(words) > 0 {
			set("triggers", words, true)
		}
	}
	if empty("source") && source.URL != "" {
		set("source", source.URL, true)
	}
	if empty("modelId") && source.ModelID > 0 {
		data["modelId"] = source.ModelID
	}
	if empty("versionId") && source.VersionID > 0 {
		data["versionId"] = source.VersionID
	}
	if source.Uncensored && !e.Uncensored {
		e.Uncensored = true
	}
	if empty("tags") && len(source.Tags) > 0 {
		set("tags", tidyWords(source.Tags, 6), true)
	}
	if empty("base") {
		if source.BaseModel != "" {
			if canonical, _ := matchBase(source.BaseModel, bases); canonical != "" {
				set("base", canonical, true)
			} else {
				set("base", source.BaseModel, true)
			}
		} else if base := headerBase(header, bases); base != "" {
			set("base", base, false)
		}
	}
	if base, _ := data["base"].(string); empty("family") {
		if _, family := matchBase(base, bases); family != "" {
			set("family", family, false)
		}
	}
	// The text model suggests what neither the source nor the file gave, and a tidy name for one
	// still named after its file; a failure leaves what was found.
	untidy := e.Name == "" || e.Name == radiance.ModelName(e.ID)
	if untidy || e.Description == "" || empty("role") || empty("triggers") || empty("tags") {
		suggested, err := l.suggestLora(ctx, e, data, source, header)
		if err != nil {
			slog.Warn("The text model could not suggest a LoRA's details", "lora", e.ID, "error", err)
		}
		if suggested.Name != "" && untidy {
			e.Name = suggested.Name
			mark("name", e.Name, false)
		}
		if suggested.Description != "" && e.Description == "" {
			e.Description = suggested.Description
			mark("description", e.Description, false)
		}
		if suggested.Role != "" && empty("role") {
			set("role", suggested.Role, false)
		}
		if len(suggested.Triggers) > 0 && empty("triggers") {
			set("triggers", suggested.Triggers, false)
		}
		if len(suggested.Tags) > 0 && empty("tags") {
			set("tags", suggested.Tags, false)
		}
	}
	if len(marks) > 0 {
		data["filled"] = marks
	}
	e.Name = truncateBytes(e.Name, MaxEntryName)
	e.Description = truncateBytes(e.Description, MaxEntryDescription)
	e.Data, _ = json.Marshal(data)
	out.Entry = e
	return out, nil
}

// truncateBytes trims s to at most limit UTF-8 bytes without splitting a rune.
func truncateBytes(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	for limit > 0 && (s[limit]&0xc0) == 0x80 {
		limit--
	}
	return strings.TrimSpace(s[:limit])
}

// loraBases maps each base model a card takes LoRAs of to that card's family.
func (l library) loraBases(ctx context.Context) (map[string]string, error) {
	raw, err := l.Radiance.Models(ctx)
	if err != nil {
		return nil, err
	}
	var list struct {
		Data []struct {
			Metadata struct {
				FamilyName     string   `json:"family_name"`
				LoRABaseModels []string `json:"lora_base_models"`
			} `json:"metadata"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	bases := map[string]string{}
	for _, m := range list.Data {
		for _, base := range m.Metadata.LoRABaseModels {
			if bases[base] == "" {
				bases[base] = m.Metadata.FamilyName
			}
		}
	}
	return bases, nil
}

// matchBase maps a LoRA base model name to a Radiance card's lora_base_models key and family,
// preferring an exact match and otherwise the first sorted card base that BaseSuits accepts.
func matchBase(base string, bases map[string]string) (string, string) {
	if base == "" {
		return "", ""
	}
	if family, ok := bases[base]; ok {
		return base, family
	}
	var keys []string
	for k := range bases {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, taken := range keys {
		if radiance.BaseSuits(base, taken) {
			return taken, bases[taken]
		}
	}
	return "", ""
}

// headerBase is the base model a header's training metadata names, among those the cards take.
func headerBase(header map[string]string, bases map[string]string) string {
	words := strings.FieldsFunc(strings.ToLower(strings.Join([]string{header["ss_base_model_version"], header["modelspec.architecture"], header["ss_sd_model_name"]}, " ")),
		func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '.' })
	for _, h := range headerBases {
		if !slices.ContainsFunc(h.words, func(w string) bool {
			return !slices.ContainsFunc(words, func(word string) bool { return strings.Contains(word, w) })
		}) {
			matched, _ := matchBase(h.base, bases)
			return matched
		}
	}
	return ""
}

func firstOf(values ...string) string {
	for _, v := range values {
		if v = strings.TrimSpace(v); v != "" {
			return v
		}
	}
	return ""
}

func splitWords(phrase string) []string {
	var words []string
	for word := range strings.SplitSeq(phrase, ",") {
		if word = strings.TrimSpace(word); word != "" {
			words = append(words, word)
		}
	}
	return words
}

type loraID struct {
	ID string `json:"-" path:"id"`
}

// fill answers a LoRA record with its empty fields filled in, without saving it.
func (l library) fill(ctx context.Context, a store.Account, in loraID) (Filled, error) {
	if err := l.MayManageFiles(a); err != nil {
		return Filled{}, err
	}
	e, err := get(ctx, l.Store, 0, "loras", in.ID)
	if errors.Is(err, sql.ErrNoRows) {
		e, err = Entry{Kind: "loras", ID: in.ID, Name: radiance.ModelName(in.ID), Data: json.RawMessage("{}")}, nil
	}
	if err != nil {
		return Filled{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the LoRA")
	}
	filled, err := l.fillLora(context.WithValue(ctx, waitingKey{}, true), e)
	return filled, plugin.DownloadError(err)
}

// recordNewLora saves a record for a LoRA file that arrived without one, so a run can name it at
// once, then fills it in from its metadata and header, which can wait a long time for the text model.
func (l library) recordNewLora(ctx context.Context, file string) {
	id := strings.TrimSuffix(file, ".safetensors")
	if _, err := get(ctx, l.Store, 0, "loras", id); !errors.Is(err, sql.ErrNoRows) {
		return
	}
	saved, err := l.keepLora(ctx, l.bareLora(ctx, id))
	if err != nil {
		slog.Warn("Studio could not record a new LoRA", "file", file, "error", err)
		return
	}
	filled, err := l.fillLora(radiance.WithBackground(ctx), saved)
	if err == nil {
		// What was found is kept where Studio stopped the text model.
		saved, err = l.keepLora(context.WithoutCancel(ctx), filled.Entry)
	}
	// Someone's own change to the record meanwhile stays as they made it.
	if errors.Is(err, errConflict) {
		return
	}
	if err != nil {
		slog.Warn("Studio could not fill in a new LoRA's record", "file", file, "error", err)
		return
	}
	l.applyBase(ctx, saved)
}

// bareLora is a new LoRA's record with only what its source said of it: its name, which version it
// is and whether it is uncensored.
func (l library) bareLora(ctx context.Context, id string) Entry {
	e := Entry{Kind: "loras", ID: id, Name: radiance.ModelName(id), Data: json.RawMessage("{}")}
	listing, err := l.Agent.List(ctx)
	if err != nil {
		slog.Warn("Studio could not read a new LoRA's metadata", "lora", id, "error", err)
	}
	i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == "loras" && f.Name == id+".safetensors" })
	if i < 0 {
		return e
	}
	source := sourceOf(listing.Files[i].Metadata)
	if source == nil {
		return e
	}
	data := map[string]any{}
	if source.ModelID > 0 {
		data["modelId"] = source.ModelID
	}
	if source.VersionID > 0 {
		data["versionId"] = source.VersionID
	}
	if name := truncateBytes(strings.TrimSpace(source.Name), MaxEntryName); name != "" {
		e.Name = name
		data["filled"] = map[string]any{"name": map[string]any{"by": "found", "value": name}}
	}
	e.Uncensored = source.Uncensored
	e.Data, _ = json.Marshal(data)
	return e
}

// keepLora saves a LoRA's record as Studio's own and tells everyone who sees it.
func (l library) keepLora(ctx context.Context, e Entry) (Entry, error) {
	var saved Entry
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		saved, err = save(ctx, tx, e, 0)
		return err
	})
	if err == nil {
		l.changed(ctx, itemSaved, saved)
	}
	return saved, err
}

// applyBase writes an installed LoRA record's base model into its file's metadata, where Radiance
// reads which models take it.
func (l library) applyBase(ctx context.Context, e Entry) {
	var data struct{ Base string }
	if e.Kind != "loras" || e.Owner != 0 || l.Agent == nil || json.Unmarshal(e.Data, &data) != nil || data.Base == "" {
		return
	}
	_, err := l.Agent.PatchLoRAMetadata(ctx, e.ID+".safetensors", map[string]any{"base_model": data.Base})
	if missing, ok := errors.AsType[*agent.Error](err); err != nil && (!ok || missing.Status != http.StatusNotFound) {
		slog.Warn("Studio could not write a LoRA's base model to its metadata", "lora", e.ID, "error", err)
	}
}
