package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

// axisWeights are how often each kind of comparison is drawn where the base offers it, in percent.
var axisWeights = map[string]float64{"model": 35, "lora": 30, "strength": 25, "wording": 5, "cfg": 2}

// A wording comparison makes its base again as written and as the writer rewords it (reworded).
const (
	newWording = "New Wording"
	reworded   = "Describe the same picture in new words: keep every subject, action, setting, light and framing, and change only the wording and structure, as the model's prompting guide prefers."
)

// poorCompared is how often a model the account likes poorly is compared, against another.
const poorCompared = .35

// tripleEvery: one comparison in this many compares three sides, where the base and allowance allow.
const tripleEvery = 4

var strengthLadder = []float64{.4, .6, .8, 1, 1.2}

// lora is one entry of a request's LoRA stack.
type lora struct {
	Name   string  `json:"name"`
	Weight float64 `json:"weight"`
}

// UnmarshalJSON also reads "name:weight", as an item's settings give a request's LoRAs.
func (l *lora) UnmarshalJSON(raw []byte) error {
	type entry lora
	var text string
	if json.Unmarshal(raw, &text) != nil {
		return json.Unmarshal(raw, (*entry)(l))
	}
	*l = lora{Name: text, Weight: 1}
	if i := strings.LastIndex(text, ":"); i > 0 {
		if weight, err := strconv.ParseFloat(text[i+1:], 64); err == nil {
			*l = lora{Name: text[:i], Weight: weight}
		}
	}
	return nil
}

// within holds a LoRA's strength to the range it takes.
func within(k library.LoRAs, name string, w float64) float64 {
	low, high := k.Of(name).Range()
	return min(max(w, low), high)
}

// ladder is the strengths Dream compares a LoRA at: strengthLadder, else five steps across its
// record's range.
func ladder(k library.LoRAs, name string) []float64 {
	r := k.Of(name).StrengthRange
	if r == nil {
		return strengthLadder
	}
	var out []float64
	for i := range 5 {
		w := math.Round((r[0]+(r[1]-r[0])*float64(i)/4)*20) / 20
		if !slices.Contains(out, w) {
			out = append(out, w)
		}
	}
	return out
}

// base is an image a comparison, revisit, series or clip starts from, or a clip a comparison does.
type base struct {
	id int64
	// prompt is what it was made from, else its caption; caption and tags are what it shows.
	prompt     string
	caption    string
	tags       []string
	model      string
	params     map[string]any
	projectID  *int64
	references []int64
	// roles are the references' roles, in order.
	roles []string
	// muted are the references sent without their sound.
	muted []int64
	// dreamLiked is true when it was liked in Dream, rather than only in the gallery.
	dreamLiked bool
	// standing is how the person has taken it.
	standing string
	// hasContext is true when it carries Chat, set, item, or project context.
	hasContext bool
	// created, unopened and vector are when it was made, whether it was never opened and what it
	// shows, which spread draws apart by.
	created  int64
	unopened bool
	vector   []float32
	// chat is the chat it was made in, parent what it was made from and shape its width over its height.
	chat   string
	parent int64
	shape  float64
}

// likes are its prompt where they liked it, as a card's Why lists what it drew from.
func (b base) likes() []string {
	if b.standing != likedStanding {
		return nil
	}
	return []string{b.prompt}
}

func (b base) loras() []lora { return stackOf(b.params["loras"]) }

// stackOf reads a request's LoRA stack.
func stackOf(value any) []lora {
	var out []lora
	raw, _ := json.Marshal(value)
	_ = json.Unmarshal(raw, &out)
	return out
}

func names(stack []lora) []string {
	out := make([]string, len(stack))
	for i, l := range stack {
		out[i] = l.Name
	}
	return out
}

// copies are the actions whose result shows its parent's picture again; any other Dream result made
// from a picture (a revisit, a love take, a series shot) is a scene of its own.
const copies = `('edit','recreate','upscale')`

// unanimated is SQL for whether the image whose ID is in column was never animated, nor any copy of
// it: another picture up, down or beside it in its line of edits, recreations, upscales and comparison
// sides. A clip counts from the moment its job waits, still counts once deleted (its job stays) and
// counts whichever Dream card made it; a card that stands counts before its job does. ?1 is the account.
func unanimated(column string) string {
	return column + ` NOT IN (WITH RECURSIVE shown(id) AS (
			SELECT r.media_id FROM jobs j JOIN job_references r ON r.job_id=j.id WHERE j.account_id=?1 AND j.kind='video' AND j.status NOT IN ('failed','cancelled')
			UNION SELECT parent_id FROM jobs WHERE account_id=?1 AND kind='video' AND status NOT IN ('failed','cancelled')
			UNION SELECT parent_id FROM media WHERE account_id=?1 AND kind='video'
			UNION SELECT r.value FROM dream_cards c, json_each(c.inputs,'$.referenceIds') r WHERE c.account_id=?1 AND c.kind='video' AND c.status NOT IN ('withdrawn','failed')),
		edges(copy,original) AS (SELECT id,parent_id FROM media i WHERE account_id=?1 AND kind='image' AND parent_id IS NOT NULL AND (action IN ` + copies + `
				OR EXISTS(SELECT 1 FROM dream_jobs d JOIN dream_cards c ON c.id=d.card_id WHERE d.job_id=i.job_id AND c.source='comparison'))
			UNION SELECT upscale_id,id FROM media WHERE account_id=?1 AND kind='image' AND upscale_id IS NOT NULL),
		near(id,other) AS MATERIALIZED (SELECT copy,original FROM edges UNION SELECT original,copy FROM edges),
		animated(id) AS (SELECT m.id FROM shown JOIN media m ON m.id=shown.id WHERE m.kind='image'
			UNION SELECT near.other FROM animated JOIN near ON near.id=animated.id)
		SELECT id FROM animated)`
}

// openingOf is SQL for the picture the clip made by the job whose ID is in column starts on.
func openingOf(column string) string {
	return `(SELECT o.media_id FROM job_references o WHERE o.job_id=` + column + ` AND o.media_id IS NOT NULL ORDER BY o.role='start' DESC,o.position LIMIT 1)`
}

// retakeRest is how long Dream leaves a picture alone once a card has made more clips from it.
const retakeRest = 30 * 24 * time.Hour

// retaken is SQL for the pictures whose clips Dream made again: those the standing love, comparison
// or remaster cards (sources) made since a time start on. ?1 is the account.
func retaken(sources, since string) string {
	return `(SELECT coalesce(` + openingOf("s.job_id") + `,c.inputs->>'$.referenceIds[0]') AS picture FROM dream_cards c LEFT JOIN media s ON s.id=c.source_id
		WHERE c.account_id=?1 AND c.kind='video' AND c.source IN (` + sources + `) AND c.status NOT IN ('withdrawn','failed') AND c.created_at>=` + since + ` AND picture IS NOT NULL)`
}

// likedStanding is the standing of an item the person liked; others are kept, collected and made,
// each as a card's reason says it.
const likedStanding = "liked"

// madeStanding is that of an item they made and left as it is.
const madeStanding = "made"

// How much two images share for one to carry on the other: at least followOverlap of their prompts'
// words, or embeddings at most followDistance apart.
const (
	followOverlap  = .2
	followDistance = .3
)

// follows reports whether b, made after start, carries it on: made from it or showing much the same,
// in the same shape and project, but not the same prompt run again.
func (b base) follows(start base) bool {
	if math.Abs(b.shape-start.shape) > .02 || normalised(b.prompt) == normalised(start.prompt) ||
		(b.projectID == nil) != (start.projectID == nil) || b.projectID != nil && *b.projectID != *start.projectID {
		return false
	}
	return b.parent == start.id || slices.Contains(b.references, start.id) ||
		prompts.Overlap(b.prompt, start.prompt, "") >= followOverlap || distance(b.vector, start.vector) <= followDistance
}

// basePool is how many items likedBases draws from, of which it spreads the unused apart.
const basePool = 160

// likedBases are the account's items of a kind that can start new work, in the order they should:
// those never used go before any that was, and those by how often they were (use_count), then by how
// long ago. The unused go by how the person took them: liked, then accepted from Dream or put in a
// collection, then those they made in the composer or Chat and still have a day later, or starred
// from outside Studio. Only liked clips start work.
//
// Nothing hidden, deleted, disliked or passed is offered, nor anything without a prompt or a caption
// to check against Taste. An item isn't used by the same source twice within a week; an image is
// animated once (unanimated), and a clip compared only after its picture's rest (retakeRest). Items
// with references come only where `referenced` allows them, and those from outside only for an
// animation or a revisit, which need neither their model nor their settings. A like's own takes
// (love) come with every like, so they are no use.
func likedBases(ctx context.Context, tx *sql.Tx, account int64, kind, source string, limit int, referenced bool) ([]base, error) {
	return basesIn(ctx, tx, account, kind, source, limit, referenced, nil)
}

// basesIn are likedBases, of those made in chats alone where it names any.
func basesIn(ctx context.Context, tx *sql.Tx, account int64, kind, source string, limit int, referenced bool, chats []string) ([]base, error) {
	now := time.Now()
	since := now.Add(-7 * 24 * time.Hour).UnixMilli()
	pool := limit
	if pool > 0 {
		pool = max(pool, basePool)
	}
	allowed := "1"
	switch {
	case source == "animate":
		allowed = unanimated("m.id")
	case kind == "video":
		allowed = `coalesce(` + openingOf("m.job_id") + ` NOT IN ` + retaken("'love','comparison','remaster'", strconv.FormatInt(now.Add(-retakeRest).UnixMilli(), 10)) + `,1)`
	}
	args := []any{account, source, since, pool, referenced, kind, now.Add(-24 * time.Hour).UnixMilli()}
	if len(chats) > 0 {
		list, err := json.Marshal(chats)
		if err != nil {
			return nil, err
		}
		allowed += " AND m.origin='chat' AND m.origin_ref IN (SELECT value FROM json_each(?8))"
		args = append(args, string(list))
	}
	rows, err := tx.QueryContext(ctx, `WITH worked(id,job,at) AS (
			SELECT j.parent_id,j.id,j.created_at FROM jobs j WHERE j.account_id=?1 AND j.parent_id IS NOT NULL AND j.kind!='upscale' AND j.action NOT IN ('upscale','frame')
				AND j.status NOT IN ('failed','cancelled') AND NOT `+store.UpgradeJobSQL+`
			UNION SELECT r.media_id,j.id,j.created_at FROM jobs j JOIN job_references r ON r.job_id=j.id WHERE j.account_id=?1 AND r.media_id IS NOT NULL
				AND j.status NOT IN ('failed','cancelled') AND NOT `+store.UpgradeJobSQL+`),
		used(id,at) AS (
			SELECT id,at FROM worked WHERE NOT EXISTS(SELECT 1 FROM dream_jobs d JOIN dream_cards c ON c.id=d.card_id WHERE d.job_id=worked.job AND c.source_id=worked.id)
			UNION ALL SELECT parent_id,created_at FROM media WHERE account_id=?1 AND job_id IS NULL AND parent_id IS NOT NULL AND action NOT IN ('upscale','frame')
			UNION ALL SELECT source_id,created_at FROM dream_cards WHERE account_id=?1 AND source_id IS NOT NULL AND source!='love' AND status NOT IN ('withdrawn','failed')),
		usage AS MATERIALIZED (SELECT id,count(*) AS use_count,max(at) AS last_used_at FROM used GROUP BY id),
		found AS (SELECT m.id,coalesce(u.use_count,0) AS use_count,coalesce(u.last_used_at,0) AS last_used_at,
				m.origin IN ('upload','share','import','civitai','reddit') AS outside,
				CASE WHEN m.verdict='star' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='like') THEN 'liked'
					WHEN m.origin IN ('upload','share','import','civitai','reddit') THEN ''
					WHEN EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='keep') THEN 'kept'
					WHEN EXISTS(SELECT 1 FROM gallery_collection_media g WHERE g.media_id=m.id) THEN 'collected'
					WHEN m.origin IN ('composer','chat') AND m.created_at<?7 THEN 'made' ELSE '' END AS standing,
				((m.origin='chat' AND m.origin_ref!='') OR trim(m.notes)!=''
					OR EXISTS(SELECT 1 FROM sets s WHERE s.id=m.set_id AND trim(s.notes)!='')
					OR EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)) AS context
			FROM media m LEFT JOIN usage u ON u.id=m.id
			WHERE m.account_id=?1 AND m.kind=?6 AND m.deleted_at IS NULL AND m.hidden=0 AND (m.prompt!='' OR m.kind='image' AND trim(m.caption)!='') AND m.action NOT IN ('frame','video-edit')
			AND m.verdict!='hide' AND (m.verdict='star' OR NOT EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='pass'))
			AND (?5 OR NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id))
			AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source=?2 AND c.status NOT IN ('withdrawn','failed') AND c.created_at>=?3)
			AND (?6='image' OR m.action!='upscale' AND NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NULL))
			AND `+allowed+`),
		tiered AS (SELECT *,CASE WHEN use_count>0 THEN 3 WHEN outside THEN 2 WHEN standing='liked' THEN 0 WHEN standing='made' THEN 2 ELSE 1 END AS tier
			FROM found WHERE (standing='liked' OR standing!='' AND ?6='image') AND (NOT outside OR ?6='image' AND ?2 IN ('animate','revisit'))),
		drawn AS (SELECT *,row_number() OVER (PARTITION BY tier,use_count,context ORDER BY random()) AS turn FROM tiered
			ORDER BY tier,use_count,last_used_at,turn LIMIT ?4)
		SELECT m.id,m.prompt,m.caption,m.tags,m.model,m.settings,
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL),
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL),
		EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='like'),
		d.tier,d.standing,d.outside,d.context,m.created_at,m.viewed_at IS NULL,
		iif(?4>0,(SELECT v.vector FROM media_vectors v WHERE v.media_id=m.id LIMIT 1),NULL),
		iif(m.origin='chat',m.origin_ref,''),coalesce(m.parent_id,0),coalesce(1.0*m.width/nullif(m.height,0),0)
		FROM drawn d JOIN media m ON m.id=d.id ORDER BY d.tier,d.use_count,d.last_used_at,d.turn`, args...)
	if err != nil {
		return nil, err
	}
	var tiers [4][]base
	if _, err := store.Collect(rows, func(rows *sql.Rows) (base, error) {
		var b base
		var tier int
		var outside bool
		var settings, tags, refs, roles, muted, vector []byte
		if err := rows.Scan(&b.id, &b.prompt, &b.caption, &tags, &b.model, &settings, &b.projectID, &refs, &roles, &muted, &b.dreamLiked,
			&tier, &b.standing, &outside, &b.hasContext, &b.created, &b.unopened, &vector,
			&b.chat, &b.parent, &b.shape); err != nil {
			return b, err
		}
		b.vector = store.DecodeVector(vector)
		_ = json.Unmarshal(tags, &b.tags)
		_ = json.Unmarshal(refs, &b.references)
		_ = json.Unmarshal(roles, &b.roles)
		_ = json.Unmarshal(muted, &b.muted)
		if strings.TrimSpace(b.prompt) == "" {
			b.prompt = strings.TrimSpace(b.caption)
		}
		if outside {
			// Its model and settings are another program's.
			b.model = ""
		} else {
			b.params = requestOf(settings, kind)
		}
		tiers[tier] = append(tiers[tier], b)
		return b, nil
	}); err != nil {
		return nil, err
	}
	var ordered []base
	for i, tier := range tiers {
		// The used keep their order; the unused of a tier are as good as each other, so they spread.
		if i < len(tiers)-1 && limit > 0 {
			tier = blended(tier)
		}
		ordered = append(ordered, tier...)
	}
	if limit > 0 && len(ordered) > limit {
		ordered = ordered[:limit]
	}
	return ordered, nil
}

// blended spreads bases apart, taking turns between those with context (a chat, notes or a project)
// and those without, either going first, so neither waits for the other to run out.
func blended(bases []base) []base {
	var with, without []base
	for _, b := range bases {
		if b.hasContext {
			with = append(with, b)
		} else {
			without = append(without, b)
		}
	}
	with, without = farApart(with), farApart(without)
	if rand.IntN(2) == 0 {
		with, without = without, with
	}
	out := make([]base, 0, len(bases))
	for i := range max(len(with), len(without)) {
		if i < len(with) {
			out = append(out, with[i])
		}
		if i < len(without) {
			out = append(out, without[i])
		}
	}
	return out
}

// baseOf reads one item of a kind as new work builds on it: its prompt, model, settings and the
// references it was made from that are still there. Empty when the item is gone.
func baseOf(ctx context.Context, tx *sql.Tx, account, id int64, kind string) (base, error) {
	b := base{id: id}
	var settings, refs, roles, muted []byte
	err := tx.QueryRowContext(ctx, `SELECT m.prompt,m.model,m.settings,
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL)
		FROM media m WHERE m.id=? AND m.account_id=? AND m.kind=?`, id, account, kind).Scan(&b.prompt, &b.model, &settings, &refs, &roles, &muted)
	if errors.Is(err, sql.ErrNoRows) {
		return base{}, nil
	}
	_ = json.Unmarshal(refs, &b.references)
	_ = json.Unmarshal(roles, &b.roles)
	_ = json.Unmarshal(muted, &b.muted)
	b.params = requestOf(settings, kind)
	return b, err
}

// requestOf reads an item's settings as the request fields of a local job of the kind.
func requestOf(settings []byte, kind string) map[string]any {
	var s store.Settings
	_ = json.Unmarshal(settings, &s)
	out := map[string]any{}
	for key, raw := range s.Fields(kind, store.ProviderRadiance) {
		var value any
		_ = json.Unmarshal(raw, &value)
		out[key] = value
	}
	if stack := stackOf(out["loras"]); len(stack) > 0 {
		out["loras"] = stack
	}
	return out
}

// carried is what new work keeps from its source: its LoRAs, size and guidance. Steps always come
// from the model's record.
func carried(params map[string]any) map[string]any {
	out := map[string]any{}
	for _, key := range []string{"loras", "size", "guidance_scale"} {
		if value, ok := params[key]; ok {
			out[key] = value
		}
	}
	return out
}

// axis is one setting a comparison can vary, with its sides and an optional third. Subject names
// what it asks about, so its verdicts can settle it.
type axis struct {
	name, question, subject string
	sides                   []side
	third                   *side
	wide                    bool
	weight                  float64
}

// why is why a comparison varies the axis on what it starts from ("a clip you liked"), in one line.
func (x axis) why(on string, k library.LoRAs) string {
	_, id, _ := strings.Cut(x.subject, ":")
	switch x.name {
	case "model":
		return "Comparing models on " + on
	case "lora":
		if slices.ContainsFunc(x.sides, func(s side) bool { return strings.HasPrefix(s.Label, "Without ") }) {
			return "Seeing what " + k.Name(id) + " adds to " + on
		}
		return "Comparing LoRAs on " + on
	case "strength":
		return "Finding the best strength of " + k.Name(id) + " on " + on
	case "cfg":
		return "Comparing guidance on " + on
	}
	return "Comparing two wordings of " + on
}

// learnt is what past comparisons and the Library tell the planner, with the family of each
// model that takes LoRAs.
type learnt struct {
	scores   map[string]float64
	subjects map[string]subjectRecord
	// spread is how far apart each axis's next comparison reaches (subjectRecords).
	spread map[string]int
	loras  library.LoRAs
	// own is how the account's own work loads each LoRA (ownLoRAs).
	own      map[string]loraUse
	families map[string]string
	// fits reports whether Radiance has confirmed a model applies a stack of LoRAs together; nil
	// confirms every stack.
	fits func(model string, stack []string) bool
	// distilled names the models run only at the guidance they were trained for (shape.distilled),
	// and guidance is each model's default guidance, as its card states.
	distilled map[string]bool
	guidance  map[string]float64
	// poor reports whether the account likes a model's results too seldom to compare it as often as
	// others (poorCompared); nil for none.
	poor func(model string) bool
	// reword is true where a chat model can reword a prompt for a wording comparison.
	reword bool
}

// comparisonAxes lists what a comparison from this base can vary, within its project's limits:
// the model, a LoRA (with or without it, in place of one doing its job, or added to another), a
// LoRA's strength, guidance and the prompt's wording. Each side's LoRAs make sense together, and sides differ in
// one way only. A settled subject is left out, and the rest weigh by how often their comparisons showed a
// preference.
func comparisonAxes(b base, models []string, catalogue map[string][]string, p *project, k learnt, rng *rand.Rand) []axis {
	params, title := carried(b.params), k.loras.Name
	same := func(label string, model string, change map[string]any) side {
		out := map[string]any{}
		maps.Copy(out, params)
		maps.Copy(out, change)
		return side{Label: label, Model: model, Params: out}
	}
	var c constraints
	if p != nil {
		c = p.Constraints
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return len(c.Models) > 0 && !slices.Contains(c.Models, m) })
	}
	if !slices.Contains(models, b.model) {
		return nil
	}
	open := func(subject string) bool { return !k.subjects[subject].settled() }
	confirmed := func(s side) bool {
		stack := names(stackOf(s.Params["loras"]))
		return k.fits == nil || len(stack) == 0 || k.fits(s.Model, stack)
	}
	// The base's LoRAs are kept only as far as they make sense together on its model.
	stack := b.loras()
	stack = slices.DeleteFunc(stack, func(l lora) bool { return !c.allows(l.Name) })
	if fitting := k.loras.Combine(names(stack), b.prompt, nil); len(fitting) < len(stack) {
		stack = slices.DeleteFunc(stack, func(l lora) bool { return !slices.Contains(fitting, l.Name) })
		params["loras"] = stack
	}
	var out []axis
	// Another model takes the same LoRAs, so it is compared only where it offers them all.
	others := slices.DeleteFunc(slices.Clone(models), func(m string) bool {
		if m == b.model || !open(modelSubject(b.model, m)) {
			return true
		}
		for _, l := range stack {
			if !slices.Contains(catalogue[m], l.Name) || k.loras.Conflict(nil, l.Name, b.prompt) != "" {
				slog.Info("Dream skipped a model comparison", "model", m, "lora", l.Name, "reason", "the model can't take the base's LoRAs")
				return true
			}
		}
		return false
	})
	// The models compared with the base are drawn by how often comparing them showed a preference
	// and, as unanimous model comparisons widen the spread, by how far they are from the base: of
	// another family, or distilled against full.
	priority := func(m string) float64 {
		far := 0
		if k.families[m] != "" && k.families[b.model] != "" && k.families[m] != k.families[b.model] {
			far++
		}
		if k.distilled[m] != k.distilled[b.model] {
			far++
		}
		weight := k.subjects[modelSubject(b.model, m)].priority() * float64(1+k.spread["model"]*far)
		if k.poor != nil && k.poor(m) {
			weight *= poorCompared
		}
		return weight
	}
	if len(others) > 0 {
		// Each model runs at its own default guidance so CFG-3 and CFG-1 models never bleed into one another.
		modelSide := func(model string) side {
			out := map[string]any{}
			maps.Copy(out, params)
			delete(out, "guidance_scale")
			return side{Model: model, Params: out}
		}
		other := drawn(rng, others, priority)
		x := axis{name: "model", question: "Which model?", subject: modelSubject(b.model, other),
			sides: []side{modelSide(b.model), modelSide(other)}}
		if rest := slices.DeleteFunc(others, func(m string) bool { return m == other }); len(rest) > 0 {
			third := drawn(rng, rest, priority)
			side := modelSide(third)
			x.third = &side
		}
		out = append(out, x)
	}
	in := func(name string) bool { return slices.ContainsFunc(stack, func(l lora) bool { return l.Name == name }) }
	trials := slices.Clone(stack)
	for _, name := range catalogue[b.model] {
		if c.allows(name) && !in(name) {
			trials = append(trials, k.recorded(name))
		}
	}
	// LoRAs whose comparisons showed a preference without settling it go first, those the account
	// loads on the base's model ahead; untried ones count as showing one, so comparisons cover the
	// catalogue.
	rank := func(l lora) float64 {
		return k.subjects["lora:"+l.Name].priority() * k.paired(l.Name, b.model) / (1 + math.Abs(k.scores["lora:"+l.Name]))
	}
	slices.SortStableFunc(trials, func(x, y lora) int { return cmpFloat(rank(y), rank(x)) })
	// A LoRA tried on the base must suit its model and prompt; one doing the job of a LoRA in the
	// stack takes that LoRA's place.
	trials = slices.DeleteFunc(trials, func(l lora) bool {
		return !in(l.Name) && k.loras.Conflict(nil, l.Name, b.prompt) != ""
	})
	// mix is the stack without some LoRAs and with others added or restrengthened, each in place of
	// one doing its job.
	mix := func(remove []string, add ...lora) []lora {
		out := slices.DeleteFunc(slices.Clone(stack), func(l lora) bool { return slices.Contains(remove, l.Name) })
		for _, l := range add {
			rival := k.loras.Rival(names(out), l.Name)
			out = slices.DeleteFunc(out, func(e lora) bool { return e.Name == l.Name || e.Name == rival })
			out = append(out, l)
		}
		return out
	}
	toggled := slices.DeleteFunc(slices.Clone(trials), func(l lora) bool { return !open("lora:" + l.Name) })
	if len(toggled) > 0 {
		first := toggled[0]
		x := axis{name: "lora", question: "Which LoRA?", subject: "lora:" + first.Name, sides: []side{
			same("With "+title(first.Name), b.model, map[string]any{"loras": mix(nil, first)}),
			same("Without "+title(first.Name), b.model, map[string]any{"loras": mix([]string{first.Name})}),
		}}
		// One in place of a LoRA doing its job is compared with that LoRA.
		if rival := k.loras.Rival(names(stack), first.Name); rival != "" {
			x.sides[1] = same("With "+title(rival), b.model, nil)
		}
		// An on/off LoRA is only ever compared with and without it. Two LoRAs doing one job never
		// stack, so they are compared one against the other.
		if len(toggled) > 1 && !k.loras.Of(first.Name).OnOff && !k.loras.Of(toggled[1].Name).OnOff && rng.IntN(3) != 2 {
			second := toggled[1]
			if k.loras.Rival([]string{first.Name}, second.Name) != "" {
				x.sides = []side{x.sides[0], same("With "+title(second.Name), b.model, map[string]any{"loras": mix(nil, second)})}
			} else {
				third := same("With "+title(second.Name), b.model, map[string]any{"loras": mix([]string{first.Name}, second)})
				both := same(title(first.Name)+" + "+title(second.Name), b.model, map[string]any{"loras": mix(nil, first, second)})
				// A mix Radiance hasn't confirmed stays a comparison with and without the first.
				if confirmed(both) {
					x = axis{name: "lora", question: "Which LoRA mix?", subject: x.subject, wide: true, third: &third, sides: []side{
						same("With "+title(first.Name), b.model, map[string]any{"loras": mix([]string{second.Name}, first)}), both,
					}}
				}
			}
		}
		out = append(out, x)
	}
	if i := slices.IndexFunc(trials, func(l lora) bool {
		return !k.loras.Of(l.Name).OnOff && open("strength:"+l.Name) && len(ladder(k.loras, l.Name)) > 2
	}); i >= 0 {
		target := trials[i]
		var changed []float64
		for _, strength := range ladder(k.loras, target.Name) {
			if strength != target.Weight {
				changed = append(changed, strength)
			}
		}
		slices.SortStableFunc(changed, func(x, y float64) int { return cmpFloat(math.Abs(y-target.Weight), math.Abs(x-target.Weight)) })
		label := func(w float64) string { return title(target.Name) + " " + strconv.FormatFloat(w, 'f', -1, 64) }
		at := func(w float64) side {
			return same(label(w), b.model, map[string]any{"loras": mix(nil, lora{Name: target.Name, Weight: w})})
		}
		third := at(changed[1])
		// A strength already compared weighs less, keeping at least a quarter.
		share := 1 / math.Max(1, math.Min(4, math.Abs(k.scores["lora:"+target.Name])+1))
		out = append(out, axis{name: "strength", question: "Which LoRA strength?", subject: "strength:" + target.Name, wide: true,
			weight: axisWeights["strength"] * share, sides: []side{at(target.Weight), at(changed[0])}, third: &third})
	}
	// Guidance steps a third either side of the base's, else the card's default, so the ladder keeps
	// to the model's own scale; an unguided or distilled model has none.
	cfg, ok := number(params["guidance_scale"])
	if !ok {
		cfg = k.guidance[b.model]
	}
	if cfg > 1 && !k.distilled[b.model] {
		round := func(v float64) float64 { return math.Round(v*2) / 2 }
		// A third either way, or further as unanimous guidance comparisons widen the spread.
		step := float64(k.spread["cfg"]+1) / 3
		next, other := round(cfg*(1+step)), round(cfg/(1+2*step))
		x := axis{name: "cfg", question: "Which guidance?", subject: "cfg:" + b.model}
		for _, g := range []float64{cfg, next, other} {
			g = clampRange(g, c.Ranges["cfg"])
			if g > 1 && !slices.ContainsFunc(x.sides, func(s side) bool { return s.Params["guidance_scale"] == g }) {
				x.sides = append(x.sides, same(fmt.Sprintf("Guidance %g", g), b.model, map[string]any{"guidance_scale": g}))
			}
		}
		out = append(out, splitThird(x))
	}
	if k.reword {
		out = append(out, axis{name: "wording", question: "Which wording?",
			sides: []side{same("Original Wording", b.model, nil), same(newWording, b.model, nil)}})
	}
	// A comparison is planned only where Radiance has confirmed the LoRAs every side loads, as
	// makeJobs makes none whose side would lose one.
	out = slices.DeleteFunc(out, func(x axis) bool { return slices.ContainsFunc(x.sides, func(s side) bool { return !confirmed(s) }) })
	for i, x := range out {
		if x.third != nil && !confirmed(*x.third) {
			out[i].third = nil
		}
	}
	for i, x := range out {
		if len(x.sides) == 2 {
			out[i] = oneDifference(x, k.loras)
		}
	}
	out = slices.DeleteFunc(out, func(x axis) bool { return len(x.sides) < 2 || !open(x.subject) })
	for i := range out {
		x := &out[i]
		x.weight = cmp.Or(x.weight, axisWeights[x.name]) * k.subjects[x.subject].priority()
		// Unanimous LoRA comparisons favour trying a LoRA or its rival over a strength tweak.
		if x.name == "lora" {
			x.weight *= float64(1 + k.spread["lora"])
		}
	}
	return out
}

// oneDifference keeps a comparison's sides one change apart: a third side further from either
// side is left out, as is a second side further from the first, and each is logged.
func oneDifference(x axis, k library.LoRAs) axis {
	if differences(x.sides[0], x.sides[1], k) > 1 {
		slog.Info("Dream reshaped a comparison", "subject", x.subject, "left out", cmp.Or(x.sides[1].Label, x.sides[1].Model),
			"reason", "it differs from "+cmp.Or(x.sides[0].Label, x.sides[0].Model)+" in more than one way")
		x.sides = x.sides[:1]
		if x.third != nil && differences(x.sides[0], *x.third, k) <= 1 {
			x.sides, x.third = append(x.sides, *x.third), nil
		}
	}
	if x.third != nil && (differences(*x.third, x.sides[0], k) > 1 || len(x.sides) > 1 && differences(*x.third, x.sides[1], k) > 1) {
		slog.Info("Dream reshaped a comparison", "subject", x.subject, "left out", cmp.Or(x.third.Label, x.third.Model),
			"reason", "it differs from another side in more than one way")
		x.third = nil
	}
	return x
}

// differences counts the changes between two sides: the model, each other setting, each LoRA
// added, removed or restrengthened, and a LoRA in place of one doing its job counts once.
func differences(a, b side, k library.LoRAs) int {
	n := 0
	if a.Model != b.Model {
		n++
	}
	keys := map[string]bool{}
	for key := range a.Params {
		keys[key] = true
	}
	for key := range b.Params {
		keys[key] = true
	}
	delete(keys, "loras")
	for key := range keys {
		x, _ := json.Marshal(a.Params[key])
		y, _ := json.Marshal(b.Params[key])
		if string(x) != string(y) {
			n++
		}
	}
	from, to := stackOf(a.Params["loras"]), stackOf(b.Params["loras"])
	var added []string
	for _, l := range to {
		i := slices.IndexFunc(from, func(f lora) bool { return f.Name == l.Name })
		switch {
		case i < 0:
			added = append(added, l.Name)
		case from[i].Weight != l.Weight:
			n++
		}
	}
	for _, l := range from {
		if slices.ContainsFunc(to, func(t lora) bool { return t.Name == l.Name }) {
			continue
		}
		n++
		if rival := k.Rival(added, l.Name); rival != "" {
			added = slices.DeleteFunc(added, func(name string) bool { return name == rival })
		}
	}
	return n + len(added)
}

// modelSubject names a comparison of two models, whichever was the base.
func modelSubject(a, b string) string {
	pair := []string{a, b}
	slices.Sort(pair)
	return "model:" + strings.Join(pair, "|")
}

// splitThird moves a third side into an axis' optional third.
func splitThird(x axis) axis {
	if len(x.sides) == 3 {
		third := x.sides[2]
		x.sides, x.third = x.sides[:2], &third
	}
	return x
}

func clampRange(value float64, r span) float64 {
	if r.Min != nil {
		value = max(value, *r.Min)
	}
	if r.Max != nil {
		value = min(value, *r.Max)
	}
	return value
}

func cmpFloat(a, b float64) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// drawAxis picks a comparison by weight and decides its sides, in random order.
func drawAxis(axes []axis, available int) (axis, []side) {
	var total float64
	for _, x := range axes {
		total += x.weight
	}
	roll := rand.Float64() * total
	picked := axes[len(axes)-1]
	for _, x := range axes {
		if roll -= x.weight; roll < 0 {
			picked = x
			break
		}
	}
	sides := slices.Clone(picked.sides)
	if picked.third != nil && available >= 3 && (picked.wide || rand.IntN(tripleEvery) == tripleEvery-1) {
		sides = append(sides, *picked.third)
	}
	rand.Shuffle(len(sides), func(i, j int) { sides[i], sides[j] = sides[j], sides[i] })
	return picked, sides
}

// attributes are what a comparison side had of the things comparisons vary.
func attributes(model string, params map[string]any) []string {
	out := []string{"model:" + model}
	raw, _ := json.Marshal(params["loras"])
	var stack []lora
	_ = json.Unmarshal(raw, &stack)
	for _, l := range stack {
		out = append(out, "lora:"+l.Name, fmt.Sprintf("strength:%s@%.1f", l.Name, l.Weight))
	}
	if cfg, ok := number(params["guidance_scale"]); ok {
		out = append(out, fmt.Sprintf("cfg:%s:%g", model, math.Round(cfg*2)/2))
	}
	return out
}

// halfLife is how long a comparison answer takes to count half as much.
const halfLife = 60 * 24 * time.Hour

// axisScores learns from the account's answered comparisons, and with picks (Compare's) from the
// winners picked there: the things that differed between sides gain where the liked sides had them and lose
// where the passed ones did, while an accepted side neither gains nor loses; passing every side
// lowers them together, while liking or accepting every side prefers none, so what Dream shows
// most never gains by being shown. Dream reads the scores to
// choose models, LoRAs, strengths and guidance. A comparison Dream's screen passed teaches nothing,
// nor does one answered before since.
func axisScores(ctx context.Context, tx *sql.Tx, account int64, picks picker, since int64) (map[string]float64, error) {
	const answered = 500
	type answer struct {
		decided          int64
		chosen, accepted []int64
		sides            []plugin.PickSide
	}
	rows, err := tx.QueryContext(ctx, `SELECT c.decided_at,(SELECT json_group_array(m.media_id) FROM dream_members m WHERE m.card_id=c.id AND m.choice='like'),
		(SELECT json_group_array(m.media_id) FROM dream_members m WHERE m.card_id=c.id AND m.choice='keep'),
		(SELECT json_group_array(json_object('model',j.model,'request',json(j.request),'media',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))))
		 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active)
		FROM dream_cards c WHERE c.account_id=? AND c.source='comparison' AND c.status='decided' AND c.decided_by='you' AND c.decided_at>=?
		ORDER BY 1 DESC LIMIT ?`, account, since, answered)
	if err != nil {
		return nil, err
	}
	answers, err := store.Collect(rows, func(rows *sql.Rows) (a answer, err error) {
		var members, kept, jobs []byte
		if err := rows.Scan(&a.decided, &members, &kept, &jobs); err != nil {
			return a, err
		}
		if json.Unmarshal(members, &a.chosen) != nil || json.Unmarshal(kept, &a.accepted) != nil || json.Unmarshal(jobs, &a.sides) != nil {
			a.sides = nil
		}
		return a, nil
	})
	if err != nil {
		return nil, err
	}
	if picks != nil {
		picked, err := picks(ctx, tx, account, answered)
		if err != nil {
			return nil, err
		}
		for _, p := range picked {
			if p.At >= since {
				answers = append(answers, answer{decided: p.At, chosen: []int64{p.Winner}, sides: p.Sides})
			}
		}
		slices.SortStableFunc(answers, func(a, b answer) int { return cmp.Compare(b.decided, a.decided) })
		answers = answers[:min(len(answers), answered)]
	}
	scores := map[string]float64{}
	now := time.Now()
	for _, answer := range answers {
		decided, chosen, accepted := answer.decided, answer.chosen, answer.accepted
		var likedSides, passedSides, all [][]string
		for _, s := range answer.sides {
			if len(s.Media) == 0 {
				continue
			}
			attrs := attributes(s.Model, s.Request)
			all = append(all, attrs)
			if slices.ContainsFunc(s.Media, func(m int64) bool { return slices.Contains(chosen, m) }) {
				likedSides = append(likedSides, attrs)
			} else if !slices.ContainsFunc(s.Media, func(m int64) bool { return slices.Contains(accepted, m) }) {
				passedSides = append(passedSides, attrs)
			}
		}
		if len(all) < 2 || len(likedSides) == len(all) || len(likedSides)+len(passedSides) == 0 {
			continue
		}
		decay := math.Pow(.5, float64(now.Sub(time.UnixMilli(decided)))/float64(halfLife))
		counts := map[string]int{}
		for _, attrs := range all {
			for _, a := range attrs {
				counts[a]++
			}
		}
		for attr, count := range counts {
			if count == len(all) {
				continue
			}
			if len(passedSides) == len(all) {
				scores[attr] -= .5 * decay
				continue
			}
			share := func(sides [][]string) float64 {
				n := 0
				for _, attrs := range sides {
					if slices.Contains(attrs, attr) {
						n++
					}
				}
				return float64(n) / float64(max(len(sides), 1))
			}
			scores[attr] += (share(likedSides) - share(passedSides)) * decay
		}
	}
	return scores, nil
}

// picker reads Compare's picked winners (plugin.Compare.Picks).
type picker func(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]plugin.Pick, error)

// loraCatalogue reads the LoRAs Radiance offers each model, without the uncensored ones for an
// account that may not use them: of an open model those Radiance applies, and of a closed one those
// it has said it applies, since asking would open it. A pause or any change to the account's Dream
// since version stops it between asks with errConflict.
func (s *service) loraCatalogue(ctx context.Context, a store.Account, version int64, models []string) (map[string][]string, error) {
	out := map[string][]string{}
	if !a.Access.Features["loras"] {
		return out, nil
	}
	restricted, err := library.Unoffered(ctx, s.Store, a)
	// Without the list of uncensored and unreviewed LoRAs, none can be offered safely.
	if err != nil {
		slog.Warn("Dream could not read which LoRAs it may offer", "error", err)
		return out, nil
	}
	for _, model := range models {
		if !s.running(ctx, a.ID, version) {
			return nil, errConflict
		}
		if !s.Radiance.Open(ctx, model) {
			out[model] = slices.DeleteFunc(s.Radiance.KnownLoRAs(ctx, model), func(name string) bool { return restricted[name] })
			continue
		}
		listed, err := s.Radiance.LoRANames(ctx, model)
		if err != nil {
			continue
		}
		for _, name := range listed {
			if name == "" || restricted[name] {
				continue
			}
			if !s.running(ctx, a.ID, version) {
				return nil, errConflict
			}
			if fits, _ := s.Radiance.LoRAFits(ctx, model, name); fits {
				out[model] = append(out[model], name)
			}
		}
	}
	return out, nil
}

// running reports whether the account's Dream runs unchanged since version, which its pause or any
// change to its settings ends.
func (s *service) running(ctx context.Context, account, version int64) bool {
	var on bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT paused=0 AND version=? FROM dream_accounts WHERE account_id=?", version, account).Scan(&on)
	})
	return err == nil && on
}

// suited keeps of each model's LoRAs those Dream may choose for it: never an acceleration LoRA,
// which only suits its own step schedule, or an edit LoRA, since Dream's images aren't edits.
func suited(catalogue map[string][]string, k library.LoRAs) map[string][]string {
	out := map[string][]string{}
	for model, names := range catalogue {
		out[model] = slices.DeleteFunc(slices.Clone(names), func(name string) bool {
			return k.Of(name).Role == library.RoleSpeed || k.Of(name).Role == library.RoleEdit
		})
	}
	return out
}

// fitLoRAs leaves out of a request's LoRAs those that make no sense together for its prompt or
// that Radiance hasn't confirmed the model applies (fits), keeping each entry as it was written; a
// model without a family, which Dream gives only one that takes LoRAs, takes none.
func fitLoRAs(params map[string]any, k library.LoRAs, prompt, family string, fits func([]string) bool) {
	if family == "" {
		delete(params, "loras")
		return
	}
	raw, _ := json.Marshal(params["loras"])
	var entries []json.RawMessage
	if json.Unmarshal(raw, &entries) != nil || len(entries) == 0 {
		return
	}
	named := make([]string, len(entries))
	for i, entry := range entries {
		var l lora
		_ = json.Unmarshal(entry, &l)
		named[i] = l.Name
	}
	kept := k.Combine(named, prompt, fits)
	if len(kept) == len(named) {
		return
	}
	var out []json.RawMessage
	for i, entry := range entries {
		if len(out) < len(kept) && named[i] == kept[len(out)] {
			out = append(out, entry)
		}
	}
	params["loras"] = out
	if len(out) == 0 {
		delete(params, "loras")
	}
}

// loraShare is how often a learnt idea loads a LoRA the account's comparisons or Taste favour.
const loraShare = .4

// prefer steers a new idea's request by what comparisons taught: for loraShare of ideas a LoRA drawn
// (drawLoRA) from the catalogue at its favoured strength, and the model's favoured guidance.
func prefer(params map[string]any, model string, catalogue []string, k learnt, roll float64, m mix, rng *rand.Rand) {
	if _, set := params["loras"]; !set && roll < loraShare {
		if name := m.drawLoRA(catalogue, func(name string) float64 { return k.suits(name, model) }, rng); name != "" {
			params["loras"] = []lora{k.favoured(name)}
		}
	}
	// A distilled model keeps the guidance it was trained for, whatever comparisons taught.
	if k.distilled[model] {
		return
	}
	if cfg, _ := k.best("cfg:" + model + ":"); cfg != "" {
		params["guidance_scale"], _ = strconv.ParseFloat(cfg, 64)
	}
}

// settleAfter is how many of a subject's latest comparisons, ending without a preference one after
// another, settle it: Dream stops comparing it while they are within halfLife.
const settleAfter = 3

// subjectRecord is how a subject's comparisons ended within halfLife, newest first: true where
// the sides were judged differently.
type subjectRecord []bool

func (r subjectRecord) settled() bool {
	return len(r) >= settleAfter && !slices.Contains(r[:settleAfter], true)
}

// priority is the share of a subject's comparisons that showed a preference, counting one more
// that did, so an untried subject has the most.
func (r subjectRecord) priority() float64 {
	shown := 1
	for _, preferred := range r {
		if preferred {
			shown++
		}
	}
	return float64(shown) / float64(len(r)+1)
}

// spreadHistory is how many of an axis's latest comparisons set its spread, and maxSpread the
// widest it gets: guidance three thirds either way, a far model or a LoRA axis three times as
// likely.
const (
	spreadHistory = 6
	maxSpread     = 2
)

// subjectRecords reads how the account's recent comparisons of each subject ended, and how far
// apart each axis's next comparison spreads (model, lora with strength, and cfg): each comparison
// among the axis's latest spreadHistory that judged every side alike widens it one step, up to
// maxSpread, while one with a preference holds it and ages the others out. Accept All, Like, Dislike
// All and a tie judge every side alike, as does a comparison Dream skipped as too similar; judging
// one side differently shows a preference. A glitch says nothing of the sides.
func subjectRecords(ctx context.Context, tx *sql.Tx, account int64) (map[string]subjectRecord, map[string]int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.subject,(SELECT count(DISTINCT m.choice) FROM dream_members m WHERE m.card_id=c.id)>1
		FROM dream_cards c WHERE c.account_id=? AND c.source='comparison' AND c.status='decided' AND c.decided_at>=? AND c.subject!=''
		AND c.pass_reason!='glitch' ORDER BY c.decided_at DESC,c.id DESC`, account, time.Now().Add(-halfLife).UnixMilli())
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	out := map[string]subjectRecord{}
	seen, spread := map[string]int{}, map[string]int{}
	for rows.Next() {
		var subject string
		var preferred bool
		if err := rows.Scan(&subject, &preferred); err != nil {
			return nil, nil, err
		}
		out[subject] = append(out[subject], preferred)
		kind, _, _ := strings.Cut(subject, ":")
		if kind == "strength" {
			kind = "lora"
		}
		if kind == "model" || kind == "lora" || kind == "cfg" {
			if seen[kind]++; seen[kind] <= spreadHistory && !preferred {
				spread[kind] = min(maxSpread, spread[kind]+1)
			}
		}
	}
	return out, spread, rows.Err()
}

// farApart orders bases so each comes as far as it can from those before it: in what it shows (by
// its embedding), its model and the year and month it was made, with a lead for what was never
// opened. The first stays first.
func farApart(bases []base) []base {
	out := make([]base, 0, len(bases))
	rest := slices.Clone(bases)
	models, months := map[string]bool{}, map[string]bool{}
	for len(rest) > 0 {
		best, score := 0, math.Inf(-1)
		for i, c := range rest {
			if len(out) == 0 {
				break
			}
			far := 1.0
			for _, p := range out {
				far = min(far, distance(c.vector, p.vector))
			}
			s := far
			if c.unopened {
				s += .25
			}
			if !models[c.model] {
				s += .15
			}
			if !months[monthOf(c.created)] {
				s += .15
			}
			if s > score {
				best, score = i, s
			}
		}
		c := rest[best]
		out, rest = append(out, c), slices.Delete(rest, best, best+1)
		models[c.model], months[monthOf(c.created)] = true, true
	}
	return out
}

// distance is how unlike two unit-length embeddings are, from 0 to 1; one missing counts as halfway.
func distance(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return .5
	}
	return min(1, max(0, 1-store.Dot(a, b)))
}

func monthOf(ms int64) string { return time.UnixMilli(ms).Format("2006-01") }
