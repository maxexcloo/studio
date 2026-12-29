package library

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

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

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
	return c.known[kind][id] || kind == "model" && (radiance.CloudModel(id) || id == radiance.CloudFamily || strings.HasPrefix(id, radiance.CloudFamily+"-"))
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
		to := cmp.Or(c.aliases[kind][name], c.only(kind, by(fold, name), false), c.only(kind, by(checkpoint, name), false))
		if to == "" {
			return ""
		}
		return to + suffix
	}
	if to, ok := c.aliases[kind][id]; ok {
		return to
	}
	if kind == "model" {
		// The old app called the cloud models Grok, and named some kind first (video-grok-imagine-1.5).
		folded := fold(id)
		if folded == "grok" {
			return radiance.CloudFamily
		}
		for _, k := range []string{"image", "video"} {
			if rest, ok := strings.CutPrefix(folded, k+"-"+radiance.CloudFamily+"-"); ok {
				return radiance.CloudFamily + "-" + k + "-" + rest
			}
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
	if to := c.only(kind, by(fold, id), false); to != "" || kind == "template" {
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

// fold is an ID without case, an old app's custom:, legacy: or local/ prefix, a file's
// .safetensors or the difference between -, _ and spaces.
func fold(id string) string {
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
	return weights.ReplaceAllString(fold(id), "")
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
	id = strings.TrimPrefix(fold(id), "bento-")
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
	return steps.ReplaceAllString(fold(id), "")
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
func (l library) catalogue(ctx context.Context) (catalogue, error) {
	c := catalogue{known: map[string]map[string]bool{}, aliases: map[string]map[string]string{}, runs: map[string]string{}}
	raw, partial, err := l.Radiance.ListModels(ctx)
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
	c.add("model", radiance.CloudFamily)
	c.add("guide", radiance.CloudFamily)
	// A job or preference asks for no enhancing with "off".
	c.add("template", "off")
	err = l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind, id, data FROM library_items WHERE owner_id=0 AND kind IN (?, 'loras') OR kind='styles'", modelKind)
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
			kind = map[string]string{modelKind: "model", "loras": "lora", "styles": "template"}[kind]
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

// A reference is where stored data names something in the catalogue: a column, a key in a JSON
// column (key), or a JSON array (array) of IDs or of objects holding the ID in field, of the
// given ref kind when set. A row whose mapped twin already exists stays, unless the reference is
// merged, when it goes.
type reference struct {
	kind, table, column string
	key, array, field   string
	refKind, where      string
	merged              bool
}

// finished leaves jobs still to run on what they were asked to run on.
const finished = "status NOT IN ('queued','running','cancelling')"

// references are every stored reference to the catalogue.
var references = []reference{
	{kind: "model", table: "media", column: "model"},
	{kind: "lora", table: "media_loras", column: "name", merged: true},
	{kind: "lora", table: "media", column: "settings", array: "$.loras", field: "name"},
	{kind: "model", table: "jobs", column: "model", where: finished},
	{kind: "lora", table: "jobs", column: "loras", array: "$", where: finished},
	{kind: "template", table: "jobs", column: "enhance", where: finished},
	{kind: "model", table: "prompt_history", column: "model"},
	{kind: "model", table: "restricted_models", column: "model", merged: true},
	{kind: "model", table: "account_groups", column: "models", array: "$"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.imageModel", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.imageModelFast", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.imageModelQuality", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.videoModel", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.videoModelFast", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.videoModelQuality", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.textModel", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.imageModelUncensored", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.imageModelFastUncensored", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.imageModelQualityUncensored", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.videoModelUncensored", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.videoModelFastUncensored", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.videoModelQualityUncensored", where: "key='work'"},
	{kind: "model", table: "studio_settings", column: "value", key: "$.textModelUncensored", where: "key='work'"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.imageModel"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.imageModelFast"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.imageModelQuality"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.videoModel"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.videoModelFast"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.videoModelQuality"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.editModel"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.textModel"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.imageModelUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.imageModelFastUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.imageModelQualityUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.videoModelUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.videoModelFastUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.videoModelQualityUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.textModelUncensored"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.chatModel"},
	{kind: "model", table: "account_preferences", column: "value", key: "$.upscaleEngine"},
	{kind: "template", table: "account_preferences", column: "value", key: "$.enhance"},
	{kind: "model", table: "recipes", column: "model"},
	{kind: "lora", table: "recipes", column: "settings", array: "$.loras", field: "name"},
	{kind: "guide", table: "library_items", column: "id", where: "owner_id=0 AND kind='guides'"},
	{kind: "guide", table: "library_item_versions", column: "id", where: "owner_id=0 AND kind='guides'"},
	{kind: "model", table: "chat_conversations", column: "model"},
	{kind: "model", table: "chat_recreations", column: "model", merged: true},
	{kind: "model", table: "comparison_variants", column: "model"},
	{kind: "model", table: "dream_projects", column: "options", array: "$.models"},
	{kind: "lora", table: "dream_projects", column: "options", array: "$.loras"},
	{kind: "lora", table: "dream_projects", column: "options", array: "$.constraints.loras"},
	{kind: "model", table: "taste_discards", column: "model"},
	{kind: "lora", table: "taste_discards", column: "loras", array: "$"},
	{kind: "model", table: "taste_profiles", column: "value", array: "$.likes.refs", field: "id", refKind: "models"},
	{kind: "model", table: "taste_profiles", column: "value", array: "$.dislikes.refs", field: "id", refKind: "models"},
	{kind: "lora", table: "taste_profiles", column: "value", array: "$.likes.refs", field: "id", refKind: "loras"},
	{kind: "lora", table: "taste_profiles", column: "value", array: "$.dislikes.refs", field: "id", refKind: "loras"},
}

// values counts each ID a reference holds.
func (r reference) values(ctx context.Context, tx *sql.Tx) (map[string]int, error) {
	where, col := cmp.Or(r.where, "1"), r.table+"."+r.column
	var query string
	var args []any
	switch {
	case r.array != "" && r.field != "":
		query = "SELECT j.value->>?2, count(*) FROM " + r.table + ", json_each(" + col + ", ?1) j WHERE " + where + " AND j.type='object' AND (?3='' OR j.value->>'$.kind'=?3) GROUP BY 1"
		args = []any{r.array, "$." + r.field, r.refKind}
	case r.array != "":
		query = "SELECT j.value, count(*) FROM " + r.table + ", json_each(" + col + ", ?1) j WHERE " + where + " AND j.type='text' GROUP BY 1"
		args = []any{r.array}
	case r.key != "":
		query = "SELECT " + col + "->>?1, count(*) FROM " + r.table + " WHERE " + where + " AND json_type(" + col + ", ?1)='text' GROUP BY 1"
		args = []any{r.key}
	default:
		query = "SELECT " + col + ", count(*) FROM " + r.table + " WHERE " + where + " GROUP BY 1"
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
	where, col := cmp.Or(r.where, "1"), r.table+"."+r.column
	var query string
	args := []any{to, from}
	switch {
	case r.array != "" && r.field != "":
		match := "j.type='object' AND j.value->>?4=?2 AND (?5='' OR j.value->>'$.kind'=?5)"
		query = "UPDATE " + r.table + " SET " + r.column + "=json_set(" + col + ", ?3, json((SELECT json_group_array(json(CASE WHEN " + match +
			" THEN json_set(j.value, ?4, ?1) ELSE j.value END)) FROM json_each(" + col + ", ?3) j))) WHERE " + where +
			" AND EXISTS (SELECT 1 FROM json_each(" + col + ", ?3) j WHERE " + match + ")"
		args = append(args, r.array, "$."+r.field, r.refKind)
	case r.array != "":
		query = "UPDATE " + r.table + " SET " + r.column + "=json_set(" + col + ", ?3, json((SELECT json_group_array(CASE WHEN j.value=?2 THEN ?1 ELSE j.value END) FROM json_each(" +
			col + ", ?3) j))) WHERE " + where + " AND EXISTS (SELECT 1 FROM json_each(" + col + ", ?3) j WHERE j.type='text' AND j.value=?2)"
		args = append(args, r.array)
	case r.key != "":
		query = "UPDATE " + r.table + " SET " + r.column + "=json_set(" + col + ", ?3, ?1) WHERE " + where + " AND " + col + "->>?3=?2"
		args = append(args, r.key)
	default:
		query = "UPDATE OR IGNORE " + r.table + " SET " + r.column + "=?1 WHERE " + where + " AND " + r.column + "=?2"
	}
	if _, err := tx.ExecContext(ctx, query, args...); err != nil {
		return fmt.Errorf("%s.%s: %w", r.table, r.column, err)
	}
	if r.merged {
		_, err := tx.ExecContext(ctx, "DELETE FROM "+r.table+" WHERE "+where+" AND "+r.column+"=?", from)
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
func (l library) normalise(ctx context.Context, c catalogue, apply bool) (normalisation, error) {
	tables := map[string]bool{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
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
	for _, r := range references {
		if !tables[r.table] {
			continue
		}
		var held map[string]int
		err := l.Store.Read(ctx, func(tx *sql.Tx) (err error) {
			held, err = r.values(ctx, tx)
			return err
		})
		if err != nil {
			return normalisation{}, fmt.Errorf("%s.%s: %w", r.table, r.column, err)
		}
		mapped := map[string]string{}
		for id, n := range held {
			if c.has(r.kind, id) {
				continue
			}
			to := c.match(r.kind, id)
			counts[remap{Kind: r.kind, From: id, To: to}] += n
			if to != "" {
				mapped[id] = to
			}
		}
		if !apply || len(mapped) == 0 {
			continue
		}
		if err := l.Store.Write(ctx, func(tx *sql.Tx) error {
			for from, to := range mapped {
				if err := r.rewrite(ctx, tx, from, to); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return normalisation{}, err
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

// normaliseOnStart tidies once Radiance answers.
func (l library) normaliseOnStart(ctx context.Context) {
	for !l.tidy(ctx) {
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Minute):
		}
	}
}

// normalising keeps one pass at a time.
var normalising sync.Mutex

// tidy maps orphaned references when the catalogue changed since they last were, then names what
// media hold; it reports false while the catalogue is unavailable.
func (l library) tidy(ctx context.Context) bool {
	defer l.refreshNames(ctx)
	normalising.Lock()
	defer normalising.Unlock()
	c, err := l.catalogue(ctx)
	if errors.Is(err, errNoCatalogue) {
		return false
	}
	if err != nil {
		slog.Error("Studio could not read the catalogue to normalise metadata", "error", err)
		return true
	}
	l.normaliseOnce(ctx, c)
	return true
}

func (l library) normaliseOnce(ctx context.Context, c catalogue) {
	fingerprint := c.fingerprint()
	var done bool
	if err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM library_normalised WHERE fingerprint=?)", fingerprint).Scan(&done)
	}); err != nil || done {
		return
	}
	result, err := l.normalise(ctx, c, true)
	if err != nil {
		slog.Error("Studio could not normalise metadata", "error", err)
		return
	}
	if err := l.Store.Write(ctx, func(tx *sql.Tx) error {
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

func (l library) previewNormalise(ctx context.Context, a store.Account, _ plugin.None) (normalisation, error) {
	return l.normaliseNow(ctx, a, false)
}

func (l library) applyNormalise(ctx context.Context, a store.Account, _ plugin.None) (normalisation, error) {
	return l.normaliseNow(ctx, a, true)
}

// normaliseNow previews or applies normalising metadata, for administrators.
func (l library) normaliseNow(ctx context.Context, a store.Account, apply bool) (normalisation, error) {
	if a.Role != store.Administrator {
		return normalisation{}, store.ErrForbidden
	}
	c, err := l.catalogue(ctx)
	if errors.Is(err, errNoCatalogue) {
		return normalisation{}, plugin.Refuse(http.StatusFailedDependency, "Radiance or its text server isn't answering")
	}
	if err != nil {
		return normalisation{}, plugin.Missing(err, notFound)
	}
	normalising.Lock()
	result, err := l.normalise(ctx, c, apply)
	normalising.Unlock()
	if err != nil {
		return normalisation{}, plugin.Missing(err, notFound)
	}
	if result.Applied && len(result.Mapped) > 0 {
		l.refreshNames(ctx)
	}
	return result, nil
}
