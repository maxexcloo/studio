// Package references keeps what stored data calls models, LoRAs, templates and guides in line with what they are
// called now. When Radiance's cards or Library's records change, it maps each name nothing has any more to the
// one it means, wherever Studio stores it, then rebuilds the names media are shown by. It matches
// by rules alone and asks no text model.
package references

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Service mends references, and reads what they may name from Library's records and Radiance's cards.
type Service struct {
	store    *store.Store
	radiance *radiance.Client
	// references are where stored data names something, the store's and Library's own first.
	references []plugin.Reference
}

// New mends the references in the store's and Library's tables, and those declared.
func New(db *store.Store, client *radiance.Client, declared []plugin.Reference) *Service {
	return &Service{store: db, radiance: client, references: slices.Concat(stored, declared)}
}

// A catalogue is what stored references may name, by kind: "model" (Radiance's cards and Library's
// model records), "lora" (Library's LoRA records), "guide" (the keys guides are filed under: card
// families and model IDs) and "template" (Library's templates).
type catalogue struct {
	known   map[string]map[string]bool
	aliases map[string]map[string]string
	// runs maps a pool member to its pool and an alias card to the model it runs on.
	runs map[string]string
}

func (c catalogue) add(kind, id string) {
	if c.known[kind] == nil {
		c.known[kind] = map[string]bool{}
	}
	c.known[kind][id] = true
}

func (c catalogue) alias(kind, alias, id string) {
	if c.aliases[kind] == nil {
		c.aliases[kind] = map[string]string{}
	}
	if _, taken := c.aliases[kind][alias]; !taken && alias != id {
		c.aliases[kind][alias] = id
	}
}

// has reports whether id names something in the catalogue; cloud models are the gateway's, which
// Studio names by prefix, so they always do.
func (c catalogue) has(kind, id string) bool {
	if kind == "lora" {
		id, _ = strength(id)
	}
	return c.known[kind][id] || kind == "model" && (modelnames.IsCloud(id) || modelnames.HostedFamily(id) != "")
}

// strength splits a LoRA as a request names it, "name:0.8", into its name and ":0.8".
func strength(id string) (name, suffix string) {
	if i := strings.LastIndex(id, ":"); i > 0 {
		if _, err := strconv.ParseFloat(id[i+1:], 64); err == nil {
			return id[:i], id[i:]
		}
	}
	return id, ""
}

// match is what an orphaned id maps to, else "": an alias, a known rename, the same ID in another
// case or with other separators, or, for a model or guide, the one current model with the same
// words once weight formats, quantisations and the old apps' profile words are set aside. A LoRA
// keeps the strength a request gave it and may name a training checkpoint. A comma list of models
// maps when every part names or maps to one model.
// More than one candidate leaves the ID as it is.
func (c catalogue) match(kind, id string) string {
	if id == "" || c.has(kind, id) {
		return ""
	}
	if kind == "lora" {
		name, suffix := strength(id)
		to := cmp.Or(c.aliases[kind][name], c.only(kind, by(Fold, name), false), c.only(kind, by(checkpoint, name), false))
		if to == "" {
			return ""
		}
		return to + suffix
	}
	if to, ok := c.aliases[kind][id]; ok {
		return to
	}
	if kind == "model" {
		if to := modelnames.HostedNamed(Fold(id)); to != "" {
			return to
		}
		if parts := strings.Split(id, ","); len(parts) > 1 {
			to := map[string]bool{}
			for _, part := range parts {
				part = strings.TrimSpace(part)
				switch m := c.match(kind, part); {
				case c.has(kind, part):
					to[part] = true
				case m != "":
					to[m] = true
				default:
					return ""
				}
			}
			if len(to) == 1 {
				return slices.Collect(maps.Keys(to))[0]
			}
			return ""
		}
	}
	if to := c.only(kind, by(Fold, id), false); to != "" || kind == "template" {
		return to
	}
	return cmp.Or(c.only(kind, by(base, id), true), c.only(kind, by(words, id), true))
}

// only is the one ID or alias that is the same, else ""; collapsed, a pool member counts as its
// pool and an alias card as the model it runs on.
func (c catalogue) only(kind string, same func(string) bool, collapsed bool) string {
	found := map[string]bool{}
	for known := range c.known[kind] {
		if same(known) {
			found[known] = true
		}
	}
	for alias, to := range c.aliases[kind] {
		if same(alias) {
			found[to] = true
		}
	}
	if collapsed {
		for id := range found {
			if to, ok := c.runs[id]; ok && c.known[kind][to] {
				delete(found, id)
				found[to] = true
			}
		}
	}
	if len(found) != 1 {
		return ""
	}
	return slices.Collect(maps.Keys(found))[0]
}

// by is whether an ID's key is id's.
func by(key func(string) string, id string) func(string) bool {
	want := key(id)
	return func(known string) bool { return key(known) == want }
}

// Fold is an ID without case, an old app's custom:, legacy: or local/ prefix, a file's
// .safetensors or the difference between -, _ and spaces.
func Fold(id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	for _, prefix := range []string{"custom:", "legacy:", "local/"} {
		id = strings.TrimPrefix(id, prefix)
	}
	return strings.NewReplacer("_", "-", " ", "-").Replace(strings.TrimSuffix(id, ".safetensors"))
}

// weights is a model ID's weight format or quantisation: -bf16, -fp8, -i8, -iq8r, -q8, -q4_k_m, -int4, -nf4.
var weights = regexp.MustCompile(`-(bf16|fp\d+|int\d+|nf4|i\d+|i?q\d+[a-z0-9_-]*)$`)

// base is a model ID folded and without its weight format.
func base(id string) string {
	return weights.ReplaceAllString(Fold(id), "")
}

// noise are the words of a model ID or display name that don't tell models apart: weight formats
// and quantisations, and the old apps' words for a profile's use.
var noise = map[string]bool{
	"bf16": true, "bf16dit": true, "fp4": true, "fp8": true, "fp16": true, "nvfp4": true, "int4": true, "int8": true, "i8": true,
	"iq8r": true, "q8": true, "nf4": true, "w8a8": true, "convrot": true, "scaled": true,
	"generation": true, "reference": true, "comfyui": true, "fast": true, "quality": true,
}

// words is a model ID or display name folded, without the old app's bento- and image- or video-
// profile prefix, brackets or noise.
func words(id string) string {
	id = strings.TrimPrefix(Fold(id), "bento-")
	id = strings.TrimPrefix(strings.TrimPrefix(id, "image-"), "video-")
	var kept []string
	for word := range strings.SplitSeq(strings.NewReplacer("(", "", ")", "").Replace(id), "-") {
		if word != "" && !noise[word] {
			kept = append(kept, word)
		}
	}
	return strings.Join(kept, "-")
}

// checkpoint is a LoRA ID folded and without a training step count, such as -000001000.
func checkpoint(id string) string {
	return steps.ReplaceAllString(Fold(id), "")
}

var steps = regexp.MustCompile(`-0\d{5,}$`)

// fingerprint changes whenever the catalogue does.
func (c catalogue) fingerprint() string {
	var lines []string
	for kind, ids := range c.known {
		for id := range ids {
			lines = append(lines, "k\x00"+kind+"\x00"+id)
		}
	}
	for kind, aliases := range c.aliases {
		for alias, id := range aliases {
			lines = append(lines, "a\x00"+kind+"\x00"+alias+"\x00"+id)
		}
	}
	for from, to := range c.runs {
		lines = append(lines, "r\x00"+from+"\x00"+to)
	}
	slices.Sort(lines)
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return hex.EncodeToString(sum[:])
}

// errNoCatalogue is Radiance or a separate text server not answering, without which its models
// would look orphaned.
var errNoCatalogue = errors.New("radiance's models are unavailable")

// catalogue reads Library's records and Radiance's cards.
func (s *Service) catalogue(ctx context.Context) (catalogue, error) {
	c := catalogue{known: map[string]map[string]bool{}, aliases: map[string]map[string]string{}, runs: map[string]string{}}
	raw, partial, err := s.radiance.ListModels(ctx)
	if err != nil {
		return c, fmt.Errorf("%w: %w", errNoCatalogue, err)
	}
	if partial {
		return c, errNoCatalogue
	}
	var cards struct{ Data []radiance.Model }
	if err := json.Unmarshal(raw, &cards); err != nil {
		return c, err
	}
	for _, card := range cards.Data {
		c.add("model", card.ID)
		c.add("guide", card.ID)
		if family := card.Metadata.FamilyName; family != "" {
			c.add("guide", family)
		}
		if card.Parent != "" {
			c.runs[card.ID] = card.Parent
		}
		for _, member := range card.Pool {
			c.runs[member] = card.ID
		}
	}
	for _, family := range modelnames.HostedFamilies() {
		c.add("model", family)
		c.add("guide", family)
	}
	// A job or preference asks for no enhancing with "off".
	c.add("template", "off")
	err = s.store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind, id, data FROM library_items WHERE (owner_id=0 AND kind IN (?, 'loras')) OR kind='styles'", records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var kind, id string
			var data []byte
			if err := rows.Scan(&kind, &id, &data); err != nil {
				return err
			}
			kind = map[string]string{records.ModelKind: "model", "loras": "lora", "styles": "template"}[kind]
			c.add(kind, id)
			if kind == "model" {
				c.add("guide", id)
			}
			var held struct{ Aliases []string }
			_ = json.Unmarshal(data, &held)
			for _, alias := range held.Aliases {
				c.alias(kind, alias, id)
			}
		}
		return rows.Err()
	})
	return c, err
}

// reference is one that is read and changed here.
type reference plugin.Reference

// Finished leaves jobs still to run on what they were asked to run on.
const Finished = "status NOT IN ('queued','running','cancelling')"

// rolesSaved are Administration › Models' settings.
const rolesSaved = "key GLOB 'models.*' AND value->>'$' NOT GLOB 'preset:*'"

// presetsSaved are the chat presets offered to everyone.
const presetsSaved = "studio_settings.key='" + settings.PresetsKey + "'"

// stored are where the store's and Library's own tables name something in the catalogue. The assistant and
// each plugin say where theirs do (plugin.Reference).
var stored = []plugin.Reference{
	{Kind: "model", Table: "media", Column: "model"},
	{Kind: "lora", Table: "media_loras", Column: "name", Merged: true},
	{Kind: "lora", Table: "media", Column: "settings", Array: "$.loras", Field: "name"},
	{Kind: "model", Table: "jobs", Column: "model", Where: Finished},
	{Kind: "model", Table: "jobs", Column: "upscale_model", Where: Finished},
	{Kind: "lora", Table: "jobs", Column: "loras", Array: "$", Where: Finished},
	{Kind: "template", Table: "jobs", Column: "enhance", Where: Finished},
	{Kind: "model", Table: "prompt_history", Column: "model"},
	{Kind: "model", Table: "restricted_models", Column: "model", Merged: true},
	{Kind: "model", Table: "account_groups", Column: "models", Array: "$"},
	{Kind: "model", Table: "studio_settings", Column: "value", Key: "$", Where: rolesSaved},
	{Kind: "model", Table: "studio_settings", Column: "value", Array: "$", Field: "model", Where: presetsSaved},
	{Kind: "model", Table: "studio_settings", Column: "value", Array: "$", Field: "fallbackModel", Where: presetsSaved},
	{Kind: "model", Table: "library_items", Column: "data", Key: "$.uncensoredVersion", Where: "owner_id=0 AND kind='models'"},
	{Kind: "model", Table: "account_preferences", Column: "value", Key: "$.imageModel"},
	{Kind: "model", Table: "account_preferences", Column: "value", Key: "$.videoModel"},
	{Kind: "model", Table: "account_preferences", Column: "value", Key: "$.editModel"},
	{Kind: "model", Table: "account_preferences", Column: "value", Key: "$.textModel"},
	{Kind: "model", Table: "account_preferences", Column: "value", Key: "$.upscaleEngine"},
	{Kind: "model", Table: "account_preferences", Column: "value", Array: "$.chatPresets", Field: "model"},
	{Kind: "model", Table: "account_preferences", Column: "value", Array: "$.chatPresets", Field: "fallbackModel"},
	{Kind: "template", Table: "account_preferences", Column: "value", Key: "$.enhance"},
	{Kind: "model", Table: "recipes", Column: "model"},
	{Kind: "lora", Table: "recipes", Column: "settings", Array: "$.loras", Field: "name"},
	{Kind: "guide", Table: "library_items", Column: "id", Where: "owner_id=0 AND kind='guides'"},
	{Kind: "guide", Table: "library_item_versions", Column: "id", Where: "owner_id=0 AND kind='guides'"},
}

// values counts each ID a reference holds.
func (r reference) values(ctx context.Context, tx *sql.Tx) (map[string]int, error) {
	where, col := cmp.Or(r.Where, "1"), r.Table+"."+r.Column
	var query string
	var args []any
	switch {
	case r.Array != "" && r.Field != "":
		query = "SELECT j.value->>?2, count(*) FROM " + r.Table + ", json_each(" + col + ", ?1) j WHERE " + where + " AND j.type='object' AND (?3='' OR j.value->>'$.kind'=?3) GROUP BY 1"
		args = []any{r.Array, "$." + r.Field, r.RefKind}
	case r.Array != "":
		query = "SELECT j.value, count(*) FROM " + r.Table + ", json_each(" + col + ", ?1) j WHERE " + where + " AND j.type='text' GROUP BY 1"
		args = []any{r.Array}
	case r.Key != "":
		query = "SELECT " + col + "->>?1, count(*) FROM " + r.Table + " WHERE " + where + " AND json_type(" + col + ", ?1)='text' GROUP BY 1"
		args = []any{r.Key}
	default:
		query = "SELECT " + col + ", count(*) FROM " + r.Table + " WHERE " + where + " GROUP BY 1"
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var id sql.NullString
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return nil, err
		}
		if id.String != "" {
			out[id.String] += n
		}
	}
	return out, rows.Err()
}

// rewrite changes every from the reference holds to to.
func (r reference) rewrite(ctx context.Context, tx *sql.Tx, from, to string) error {
	where, col := cmp.Or(r.Where, "1"), r.Table+"."+r.Column
	var query string
	args := []any{to, from}
	switch {
	case r.Array != "" && r.Field != "":
		match := "j.type='object' AND j.value->>?4=?2 AND (?5='' OR j.value->>'$.kind'=?5)"
		query = "UPDATE " + r.Table + " SET " + r.Column + "=json_set(" + col + ", ?3, json((SELECT json_group_array(json(CASE WHEN " + match +
			" THEN json_set(j.value, ?4, ?1) ELSE j.value END)) FROM json_each(" + col + ", ?3) j))) WHERE " + where +
			" AND EXISTS (SELECT 1 FROM json_each(" + col + ", ?3) j WHERE " + match + ")"
		args = append(args, r.Array, "$."+r.Field, r.RefKind)
	case r.Array != "":
		query = "UPDATE " + r.Table + " SET " + r.Column + "=json_set(" + col + ", ?3, json((SELECT json_group_array(CASE WHEN j.value=?2 THEN ?1 ELSE j.value END) FROM json_each(" +
			col + ", ?3) j))) WHERE " + where + " AND EXISTS (SELECT 1 FROM json_each(" + col + ", ?3) j WHERE j.type='text' AND j.value=?2)"
		args = append(args, r.Array)
	case r.Key != "":
		query = "UPDATE " + r.Table + " SET " + r.Column + "=json_set(" + col + ", ?3, ?1) WHERE " + where + " AND " + col + "->>?3=?2"
		args = append(args, r.Key)
	default:
		query = "UPDATE OR IGNORE " + r.Table + " SET " + r.Column + "=?1 WHERE " + where + " AND " + r.Column + "=?2"
	}
	if _, err := tx.ExecContext(ctx, query, args...); err != nil {
		return fmt.Errorf("%s.%s: %w", r.Table, r.Column, err)
	}
	if r.Merged {
		_, err := tx.ExecContext(ctx, "DELETE FROM "+r.Table+" WHERE "+where+" AND "+r.Column+"=?", from)
		return err
	}
	return nil
}

// A remap is an orphaned ID and what it maps to, with the rows holding it; an orphan has no To.
type remap struct {
	Kind string `json:"kind"`
	From string `json:"from"`
	To   string `json:"to,omitempty"`
	Rows int    `json:"rows"`
}

// normalisation is what a pass mapped and what it left orphaned, and whether it changed anything.
type normalisation struct {
	Mapped   []remap `json:"mapped"`
	Orphaned []remap `json:"orphaned"`
	Applied  bool    `json:"applied"`
}

// normalise maps every orphaned reference it can to what it now names, apply writing the change.
// Each reference is read outside the write lock, then written, if it maps anything, in its own transaction.
func (s *Service) normalise(ctx context.Context, c catalogue, apply bool) (normalisation, error) {
	tables := map[string]bool{}
	err := s.store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT name FROM sqlite_master WHERE type='table'")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				return err
			}
			tables[name] = true
		}
		return rows.Err()
	})
	if err != nil {
		return normalisation{}, err
	}
	counts := map[remap]int{}
	for _, ref := range s.references {
		r := reference(ref)
		// A plugin that has never been on has no tables yet.
		if !tables[r.Table] {
			continue
		}
		var held map[string]int
		err := s.store.Read(ctx, func(tx *sql.Tx) (err error) {
			held, err = r.values(ctx, tx)
			return err
		})
		if err != nil {
			return normalisation{}, fmt.Errorf("%s.%s: %w", r.Table, r.Column, err)
		}
		mapped := map[string]string{}
		for id, n := range held {
			if c.has(r.Kind, id) {
				continue
			}
			to := c.match(r.Kind, id)
			counts[remap{Kind: r.Kind, From: id, To: to}] += n
			if to != "" {
				mapped[id] = to
			}
		}
		if !apply || len(mapped) == 0 {
			continue
		}
		if err := s.store.Write(ctx, func(tx *sql.Tx) error {
			for from, to := range mapped {
				if err := r.rewrite(ctx, tx, from, to); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return normalisation{}, err
		}
		if r.Where == rolesSaved {
			s.store.Models.RenameRoles(mapped)
		}
	}
	out := normalisation{Mapped: []remap{}, Orphaned: []remap{}, Applied: apply}
	for m, n := range counts {
		m.Rows = n
		if m.To == "" {
			out.Orphaned = append(out.Orphaned, m)
		} else {
			out.Mapped = append(out.Mapped, m)
		}
	}
	for _, list := range [][]remap{out.Mapped, out.Orphaned} {
		slices.SortFunc(list, func(a, b remap) int {
			return cmp.Or(cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.From, b.From))
		})
	}
	return out, nil
}

// TidyOnStart tidies once Radiance answers.
func (s *Service) TidyOnStart(ctx context.Context) {
	for !s.Tidy(ctx) {
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Minute):
		}
	}
}

// normalising keeps one pass at a time.
var normalising sync.Mutex

// Tidy maps orphaned references when the catalogue changed since they last were, then names what
// media hold; it reports false while the catalogue is unavailable.
func (s *Service) Tidy(ctx context.Context) bool {
	defer s.refreshNames(ctx)
	normalising.Lock()
	defer normalising.Unlock()
	c, err := s.catalogue(ctx)
	if errors.Is(err, errNoCatalogue) {
		return false
	}
	if err != nil {
		slog.Error("Studio could not read the catalogue to normalise metadata", "error", err)
		return true
	}
	s.normaliseOnce(ctx, c)
	return true
}

func (s *Service) normaliseOnce(ctx context.Context, c catalogue) {
	fingerprint := c.fingerprint()
	var done bool
	if err := s.store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM library_normalised WHERE fingerprint=?)", fingerprint).Scan(&done)
	}); err != nil || done {
		return
	}
	result, err := s.normalise(ctx, c, true)
	if err != nil {
		slog.Error("Studio could not normalise metadata", "error", err)
		return
	}
	if err := s.store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO library_normalised VALUES (1, ?) ON CONFLICT DO UPDATE SET fingerprint=excluded.fingerprint", fingerprint)
		return err
	}); err != nil {
		slog.Error("Studio could not record normalising metadata", "error", err)
	}
	rows := 0
	for _, m := range result.Mapped {
		rows += m.Rows
	}
	slog.Info("Normalised metadata", "mapped", len(result.Mapped), "rows", rows, "orphaned", len(result.Orphaned))
}

func (s *Service) Preview(ctx context.Context, a accounts.Account, _ plugin.None) (normalisation, error) {
	return s.normaliseNow(ctx, a, false)
}

func (s *Service) Apply(ctx context.Context, a accounts.Account, _ plugin.None) (normalisation, error) {
	return s.normaliseNow(ctx, a, true)
}

// normaliseNow previews or applies normalising metadata, for administrators.
func (s *Service) normaliseNow(ctx context.Context, a accounts.Account, apply bool) (normalisation, error) {
	if a.Role != accounts.Administrator {
		return normalisation{}, accounts.ErrForbidden
	}
	c, err := s.catalogue(ctx)
	if errors.Is(err, errNoCatalogue) {
		return normalisation{}, plugin.Refuse(http.StatusFailedDependency, "Radiance or its text server isn't answering")
	}
	if err != nil {
		return normalisation{}, plugin.Missing(err, records.NotFound)
	}
	normalising.Lock()
	result, err := s.normalise(ctx, c, apply)
	normalising.Unlock()
	if err != nil {
		return normalisation{}, plugin.Missing(err, records.NotFound)
	}
	if result.Applied && len(result.Mapped) > 0 {
		s.refreshNames(ctx)
	}
	return result, nil
}
