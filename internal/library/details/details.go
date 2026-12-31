// Package details fills in a LoRA's record from what its file and its source say, and asks writer's text model for
// what they leave out. It says which fields it filled, and with what, so one a person has changed stays theirs.
// It saves nothing.
package details

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/writer"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Service fills in LoRAs' records.
type Service struct{ *core.Service }

func New(c *core.Service) *Service { return &Service{c} }

// Filled is a LoRA record with its empty fields filled in, and which fields were filled: Found
// from the source's metadata or the file's own header, Suggested where Studio or its text model
// worked them out.
// The record's data keeps each under "filled" with the value given, so a field whose value differs
// since was set by a person.
type Filled struct {
	Entry     records.Entry `json:"entry"`
	Found     []string      `json:"found"`
	Suggested []string      `json:"suggested"`
}

// everyModel reads the whole catalogue, for picking a Radiance chat model to write with.
var everyModel = accounts.Account{Access: accounts.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}}

// asker is the text model details are asked of.
func (s *Service) asker() *writer.Service {
	return &writer.Service{Assistant: s.Assistant, Radiance: s.Radiance, Catalogue: func(ctx context.Context) ([]radiance.Model, error) {
		return s.Radiance.Catalogue(ctx, s.Store.Models, everyModel)
	}}
}

// roles are the roles a LoRA record may state, as the text model names them.
func roles() []string {
	out := make([]string, len(loras.Roles))
	for i, r := range loras.Roles {
		out[i] = string(r)
	}
	return out
}

// headerNames are the trainers' names for a base model that say too little to match a card's.
var headerNames = map[string]string{
	"flux.1":                   "Flux.1 D",
	"flux.2":                   "Flux.2 D",
	"flux1":                    "Flux.1 D",
	"flux2":                    "Flux.2 D",
	"sd_v1":                    "SD 1.5",
	"stable-diffusion-v1/lora": "SD 1.5",
}

// FillRecord fills in a LoRA record's empty fields from its file's metadata (what Civitai said of
// it) and the file's own safetensors header, then the base model and family the cards take. The
// record isn't saved. waiting says a person waits on it.
func (s *Service) FillRecord(ctx context.Context, e records.Entry, waiting bool) (Filled, error) {
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return Filled{}, err
	}
	name := e.ID + ".safetensors"
	var source *records.Source
	for _, f := range listing.Files {
		if f.Directory == "loras" && f.Name == name {
			source = records.SourceOf(f.Metadata)
		}
	}
	header, err := s.Agent.Header(ctx, "loras", name)
	if err != nil {
		return Filled{}, err
	}
	bases, err := s.loraBases(ctx)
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
		named := func(k string) bool { return k == key }
		out.Found, out.Suggested = slices.DeleteFunc(out.Found, named), slices.DeleteFunc(out.Suggested, named)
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
		source = &records.Source{}
	}
	// A name or description a person hasn't written stays open to a better one.
	open := func(key, value string) bool {
		given, _ := marks[key].(map[string]any)
		return value == "" || given["by"] == "found" && given["value"] == value
	}
	untidy := e.Name == modelnames.FromID(e.ID) || open("name", e.Name)
	if title := tidyTitle(records.FirstOf(source.Name, header["modelspec.title"], header["ss_output_name"])); title != "" && untidy && title != e.Name {
		e.Name = title
		mark("name", title, true)
	}
	wordy := open("description", e.Description)
	said := records.FirstOf(source.Description, header["modelspec.description"])
	if said != "" && e.Description == "" {
		e.Description = said
		mark("description", said, true)
	}
	if low, high, ok := strengthsIn(said); ok {
		if low < high && empty("strengthRange") {
			set("strengthRange", []float64{low, high}, true)
		}
		if empty("strength") {
			set("strength", usualStrength(low, high), low == high)
		}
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
	// The text model suggests what neither the source nor the file gave, and a name and description
	// that read like the reviewed records'; a failure leaves what was found.
	if untidy || wordy || empty("role") || empty("triggers") || empty("tags") {
		family, _ := data["family"].(string)
		examples, err := s.reviewedLoras(ctx, e.ID, family)
		if err != nil {
			return Filled{}, err
		}
		suggested, err := s.asker().Suggest(ctx, writer.LoRA{ID: e.ID, Name: e.Name, Description: e.Description, Base: data["base"], Triggers: data["triggers"],
			Source: source.URL, Header: header, Roles: roles(), Reviewed: examples}, waiting)
		if err != nil {
			slog.Warn("The text model could not suggest a LoRA's details", "lora", e.ID, "error", err)
			// What it answered with an error is what was refused.
			suggested = writer.Details{}
		} else {
			suggested.Triggers, suggested.Tags = tidyWords(suggested.Triggers, 10), tidyWords(suggested.Tags, 6)
		}
		if suggested.Name != "" && untidy && suggested.Name != e.Name {
			e.Name = suggested.Name
			mark("name", e.Name, false)
		}
		if suggested.Description != "" && wordy && suggested.Description != e.Description {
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
	e.Name = truncateBytes(e.Name, records.MaxEntryName)
	e.Description = truncateBytes(e.Description, records.MaxEntryDescription)
	e.Data, _ = json.Marshal(data)
	out.Entry = e
	return out, nil
}

// bracketed is what a source's title says in brackets, such as a file's rank or the models it is for.
var bracketed = regexp.MustCompile(`\s*(\([^)]*\)|\[[^\]]*\])\s*`)

// tidyTitle is a source's title without what it says in brackets or after a dash or bar.
func tidyTitle(title string) string {
	tidy := strings.TrimSpace(bracketed.ReplaceAllString(title, " "))
	for _, mark := range []string{" — ", " | ", " || "} {
		tidy, _, _ = strings.Cut(tidy, mark)
	}
	return records.FirstOf(tidy, title)
}

// strengthRange and oneStrength find the strengths a description advises: "Strength 0.4-1.0+",
// "Slider -4 to +4", "weight slider (-5 thin to +5 heavy)", "tested strength 1.0".
var (
	strengthRange = regexp.MustCompile(`(?i)\b(?:strength|slider|weight)s?\b[^\d.]{0,20}?([+-]?\d+(?:\.\d+)?)\s*(?:\([^)]*\)|[a-z]+)?\s*(?:-|–|\bto\b)\s*([+-]?\d+(?:\.\d+)?)`)
	oneStrength   = regexp.MustCompile(`(?i)\bstrengths?\b(?:\s+(?:of|at|is))?\s*:?\s*~?(\d+(?:\.\d+)?)`)
)

// strengthsIn is the lowest and highest strength a description advises, the same where it names one.
func strengthsIn(description string) (low, high float64, ok bool) {
	number := func(s string) float64 {
		n, _ := strconv.ParseFloat(s, 64)
		return n
	}
	if m := strengthRange.FindStringSubmatch(description); m != nil {
		low, high = number(m[1]), number(m[2])
	} else if m := oneStrength.FindStringSubmatch(description); m != nil {
		low, high = number(m[1]), number(m[1])
	}
	return low, high, low >= -20 && low <= high && high > 0 && high <= 20
}

// usualStrength is the strength to start at within a range: none for a slider, which pulls to
// either side, else the middle.
func usualStrength(low, high float64) float64 {
	if low < 0 {
		return 0
	}
	return math.Round((low+high)*50) / 100
}

// reviewedLoras are up to 12 reviewed LoRA records, those of a family first, as "name: description",
// for a new one's to read like.
func (s *Service) reviewedLoras(ctx context.Context, except, family string) ([]string, error) {
	var out []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT name||': '||description FROM library_items
			WHERE owner_id=0 AND kind='loras' AND reviewed_at IS NOT NULL AND description<>'' AND id<>?
			ORDER BY coalesce(data->>'$.family','')=? DESC, id LIMIT 12`, except, family)
		if err != nil {
			return err
		}
		out, err = database.Collect(rows, func(rows *sql.Rows) (line string, err error) { return line, rows.Scan(&line) })
		return err
	})
	return out, err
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

// loraBases maps each base model a card takes LoRAs of to that card's family, passing over a base
// for videos on a card that makes only images, and the reverse.
func (s *Service) loraBases(ctx context.Context) (map[string]string, error) {
	raw, err := s.Radiance.Models(ctx)
	if err != nil {
		return nil, err
	}
	var list struct {
		Data []struct {
			Metadata struct {
				FamilyName     string   `json:"family_name"`
				LoRABaseModels []string `json:"lora_base_models"`
			} `json:"metadata"`
			Capabilities radiance.Capabilities `json:"capabilities"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	bases := map[string]string{}
	for _, m := range list.Data {
		for _, base := range m.Metadata.LoRABaseModels {
			if bases[base] == "" && m.Capabilities.MayTakeBase(base) {
				bases[base] = m.Metadata.FamilyName
			}
		}
	}
	return bases, nil
}

// matchBase maps a LoRA base model name to a Radiance card's lora_base_models key and family,
// preferring an exact match and otherwise the most specific card base that BaseSuits accepts.
func matchBase(base string, bases map[string]string) (string, string) {
	if family, ok := bases[base]; ok {
		return base, family
	}
	best := ""
	for _, taken := range slices.Sorted(maps.Keys(bases)) {
		if modelnames.BaseSuits(base, taken) && (best == "" || !modelnames.BaseSuits(best, taken)) {
			best = taken
		}
	}
	return best, bases[best]
}

// headerBase is the base model a header's training metadata names, among those the cards take: the
// checkpoint trained on says most, then the architecture and the version.
func headerBase(header map[string]string, bases map[string]string) string {
	checkpoint, architecture, version := header["ss_sd_model_name"], header["modelspec.architecture"], header["ss_base_model_version"]
	// LoRAs of these SDXL finetunes say SDXL everywhere but in the checkpoint's name.
	for _, finetune := range []string{"NoobAI", "Pony", "Illustrious"} {
		if strings.Contains(strings.ToLower(checkpoint), strings.ToLower(finetune)) {
			base, _ := matchBase(finetune, bases)
			return base
		}
	}
	for _, field := range []string{checkpoint, architecture, version} {
		// A path ends with what says most: Qwen/Qwen-Image-2.1. What it ends with may only say what
		// the model makes: MiniMax-H3/Image.
		kind := ""
		for _, name := range slices.Backward(strings.FieldsFunc(field, func(r rune) bool { return strings.ContainsRune(`/\:`, r) })) {
			if kind != "" {
				name += " " + kind
			}
			if base, _ := matchBase(name, bases); base != "" {
				return base
			}
			kind = modelnames.BaseKind(name)
		}
	}
	base, _ := matchBase(headerNames[strings.ToLower(records.FirstOf(architecture, version))], bases)
	return base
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

// LoRAID names the LoRA to fill in.
type LoRAID struct {
	ID string `json:"-" path:"id"`
}

// Fill answers a LoRA record with its empty fields filled in, without saving it.
func (s *Service) Fill(ctx context.Context, a accounts.Account, in LoRAID) (Filled, error) {
	if err := s.MayManageFiles(a); err != nil {
		return Filled{}, err
	}
	e, err := records.Get(ctx, s.Store, 0, "loras", in.ID)
	if errors.Is(err, sql.ErrNoRows) {
		e, err = records.Entry{Kind: "loras", ID: in.ID, Name: modelnames.FromID(in.ID), Data: json.RawMessage("{}")}, nil
	}
	if err != nil {
		return Filled{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the LoRA")
	}
	filled, err := s.FillRecord(ctx, e, true)
	return filled, plugin.DownloadError(err)
}

// Bare is a new LoRA's record with only what its source said of it: its name, which version it
// is and whether it is uncensored.
func Bare(listing agent.Listing, id string) records.Entry {
	e := records.Entry{Kind: "loras", ID: id, Name: modelnames.FromID(id), Data: json.RawMessage("{}")}
	i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == "loras" && f.Name == id+".safetensors" })
	if i < 0 {
		return e
	}
	source := records.SourceOf(listing.Files[i].Metadata)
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
	if name := truncateBytes(tidyTitle(source.Name), records.MaxEntryName); name != "" {
		e.Name = name
		data["filled"] = map[string]any{"name": map[string]any{"by": "found", "value": name}}
	}
	e.Uncensored = source.Uncensored
	e.Data, _ = json.Marshal(data)
	return e
}

// tidyWords trims words, drops empty and repeated ones and keeps at most limit.
func tidyWords(words []string, limit int) []string {
	out := []string{}
	for _, w := range words {
		if w = strings.TrimSpace(w); w != "" && !slices.ContainsFunc(out, func(o string) bool { return strings.EqualFold(o, w) }) {
			out = append(out, w)
		}
	}
	return out[:min(limit, len(out))]
}
