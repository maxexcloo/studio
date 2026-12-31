package learn

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Base is an image a comparison or clip starts from.
type Base struct {
	ID int64
	// Prompt is what it was made from, else its caption; caption and tags are what it shows.
	Prompt     string
	Caption    string
	Tags       []string
	Model      string
	Params     map[string]any
	ProjectID  *int64
	References []int64
	// Roles are the references' roles, in order.
	Roles []string
	// Muted are the references sent without their sound.
	Muted []int64
	// DreamLiked is true when it was liked in Dream, rather than only in the gallery.
	DreamLiked bool
	// Standing is how the person has taken it.
	Standing string
	// hasContext is true when it carries Chat, set, item, or project context.
	hasContext bool
	// created, unopened and vector are when it was made, whether it was never opened and what it
	// shows, which spread draws apart by.
	created  int64
	unopened bool
	vector   []float32
}

// Likes are its prompt where they liked it, as a card's Why lists what it drew from.
func (b Base) Likes() []string {
	if b.Standing != likedStanding {
		return nil
	}
	return []string{b.Prompt}
}

func (b Base) loras() []wire.LoRA { return StackOf(b.Params["loras"]) }

// lineOf is SQL for the images in one line with any that seeds selects by ID: what each was made from and what
// was made from it, up, down or beside it, which together are one source. ?1 is the account.
func lineOf(seeds string) string {
	return `(WITH RECURSIVE seed(id) AS (` + seeds + `),
		edges(copy,original) AS (SELECT id,parent_id FROM media WHERE account_id=?1 AND kind='image' AND parent_id IS NOT NULL
			UNION SELECT upscale_id,id FROM media WHERE account_id=?1 AND kind='image' AND upscale_id IS NOT NULL),
		near(id,other) AS MATERIALIZED (SELECT copy,original FROM edges UNION SELECT original,copy FROM edges),
		line(id) AS (SELECT m.id FROM seed JOIN media m ON m.id=seed.id WHERE m.kind='image'
			UNION SELECT near.other FROM line JOIN near ON near.id=line.id)
		SELECT id FROM line)`
}

// Unanimated is SQL for whether no image in the line of the one whose ID is in column was ever animated. A clip
// counts from the moment its job waits, still counts once deleted (its job stays) and counts whichever Dream card
// made it; a card that stands counts before its job does. ?1 is the account.
func Unanimated(column string) string {
	return column + ` NOT IN ` + lineOf(`
		SELECT r.media_id FROM jobs j JOIN job_references r ON r.job_id=j.id WHERE j.account_id=?1 AND j.kind='video' AND j.status NOT IN ('failed','cancelled')
		UNION SELECT parent_id FROM jobs WHERE account_id=?1 AND kind='video' AND status NOT IN ('failed','cancelled')
		UNION SELECT parent_id FROM media WHERE account_id=?1 AND kind='video'
		UNION SELECT r.value FROM dream_cards c, json_each(c.inputs,'$.referenceIds') r WHERE c.account_id=?1 AND c.kind='video' AND c.status NOT IN ('withdrawn','failed')`)
}

// unmade is SQL for whether Dream never made an image of any in the line of the one whose ID is in column, so a
// side of a comparison never starts another. ?1 is the account.
func unmade(column string) string {
	return column + ` NOT IN ` + lineOf(`
		SELECT source_id FROM dream_cards WHERE account_id=?1 AND kind='image' AND source_id IS NOT NULL AND status NOT IN ('withdrawn','failed')`)
}

// OpeningOf is SQL for the picture the clip made by the job whose ID is in column starts on.
func OpeningOf(column string) string {
	return `(SELECT o.media_id FROM job_references o WHERE o.job_id=` + column + ` AND o.media_id IS NOT NULL ORDER BY o.role='start' DESC,o.position LIMIT 1)`
}

// Remastered is SQL for the pictures whose clips Dream remade in full (Draft First). ?1 is the account.
var Remastered = `(SELECT coalesce(` + OpeningOf("s.job_id") + `,c.inputs->>'$.referenceIds[0]') AS picture FROM dream_cards c LEFT JOIN media s ON s.id=c.source_id
		WHERE c.account_id=?1 AND c.kind='video' AND c.source='remaster' AND c.status NOT IN ('withdrawn','failed') AND picture IS NOT NULL)`

// likedStanding is the standing of an item the person liked; others are kept, collected, made and saved,
// each as a card's reason says it.
const likedStanding = "liked"

// MadeStanding is that of an item they made and left as it is.
const MadeStanding = "made"

// BasePool is how many items LikedBases draws from, of which it spreads the unused apart.
const BasePool = 160

// LikedBases are the account's items of a kind that can start new work, in the order they should. Each
// starts it once: one any standing Dream card was made from never comes back, in that way or another. They go
// by how the person took them: liked, then accepted from Dream or put in a collection, then those they made
// in the composer or Chat and still have a day later, or starred from outside Studio, or brought from one of
// sites, those Dream learns from; and last those the person went on from themselves, the least so first.
//
// Nothing hidden, deleted, disliked or passed is offered, nor anything without a prompt or a caption to
// check against Taste. An image is animated only where nothing of its line was (Unanimated), and compared only
// where Dream made no image of its line (unmade). Items with
// references come only where `referenced` allows them, and those from outside only for an animation, which
// needs neither their model nor their settings.
func LikedBases(ctx context.Context, tx *sql.Tx, account int64, kind, source string, limit int, referenced bool, sites ...string) ([]Base, error) {
	return BasesIn(ctx, tx, account, kind, source, limit, referenced, nil, sites...)
}

// BasesIn are LikedBases, of those made in chats alone where it names any.
func BasesIn(ctx context.Context, tx *sql.Tx, account int64, kind, source string, limit int, referenced bool, chats []string, sites ...string) ([]Base, error) {
	pool := limit
	if pool > 0 {
		pool = max(pool, BasePool)
	}
	allowed := unmade("m.id")
	if source == "animate" {
		allowed = Unanimated("m.id")
	}
	saved, err := json.Marshal(append([]string{}, sites...))
	if err != nil {
		return nil, err
	}
	args := []any{account, source, pool, referenced, kind, time.Now().Add(-24 * time.Hour).UnixMilli(), string(saved)}
	if len(chats) > 0 {
		list, err := json.Marshal(chats)
		if err != nil {
			return nil, err
		}
		allowed += " AND m.origin='chat' AND m.origin_ref IN (SELECT value FROM json_each(?8))"
		args = append(args, string(list))
	}
	rows, err := tx.QueryContext(ctx, `WITH used(id,at) AS (
			SELECT j.parent_id,j.created_at FROM jobs j WHERE j.account_id=?1 AND j.parent_id IS NOT NULL AND j.kind!='upscale' AND j.action NOT IN ('upscale','frame')
				AND j.status NOT IN ('failed','cancelled') AND NOT `+provenance.UpgradeJobSQL+`
			UNION ALL SELECT r.media_id,j.created_at FROM jobs j JOIN job_references r ON r.job_id=j.id WHERE j.account_id=?1 AND r.media_id IS NOT NULL
				AND j.status NOT IN ('failed','cancelled') AND NOT `+provenance.UpgradeJobSQL+`
			UNION ALL SELECT parent_id,created_at FROM media WHERE account_id=?1 AND job_id IS NULL AND parent_id IS NOT NULL AND action NOT IN ('upscale','frame')),
		usage AS MATERIALIZED (SELECT id,count(*) AS use_count,max(at) AS last_used_at FROM used GROUP BY id),
		found AS (SELECT m.id,coalesce(u.use_count,0) AS use_count,coalesce(u.last_used_at,0) AS last_used_at,
				m.origin IN ('upload','share','import','civitai','reddit') AS outside,
				CASE WHEN m.verdict='star' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='like') THEN 'liked'
					WHEN m.origin IN (SELECT value FROM json_each(?7)) THEN 'saved'
					WHEN m.origin IN ('upload','share','import','civitai','reddit') THEN ''
					WHEN EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='keep') THEN 'kept'
					WHEN EXISTS(SELECT 1 FROM gallery_collection_media g WHERE g.media_id=m.id) THEN 'collected'
					WHEN m.origin IN ('composer','chat') AND m.created_at<?6 THEN 'made' ELSE '' END AS standing,
				((m.origin='chat' AND m.origin_ref!='') OR trim(m.notes)!=''
					OR EXISTS(SELECT 1 FROM sets s WHERE s.id=m.set_id AND trim(s.notes)!='')
					OR EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)) AS context
			FROM media m LEFT JOIN usage u ON u.id=m.id
			WHERE m.account_id=?1 AND m.kind=?5 AND m.deleted_at IS NULL AND m.hidden=0 AND (m.prompt!='' OR m.kind='image' AND trim(m.caption)!='') AND m.action NOT IN ('frame','video-edit')
			AND m.verdict!='hide' AND (m.verdict='star' OR NOT EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='pass'))
			AND (?4 OR NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id))
			AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.status NOT IN ('withdrawn','failed'))
			AND (?5='image' OR m.action!='upscale' AND NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NULL))
			AND `+allowed+`),
		tiered AS (SELECT *,CASE WHEN use_count>0 THEN 3 WHEN outside THEN 2 WHEN standing='liked' THEN 0 WHEN standing='made' THEN 2 ELSE 1 END AS tier
			FROM found WHERE (standing='liked' OR standing!='' AND ?5='image') AND (NOT outside OR ?5='image' AND ?2='animate')),
		drawn AS (SELECT *,row_number() OVER (PARTITION BY tier,use_count,context ORDER BY random()) AS turn FROM tiered
			ORDER BY tier,use_count,last_used_at,turn LIMIT ?3)
		SELECT m.id,m.prompt,m.caption,m.tags,m.model,m.settings,
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL),
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL),
		EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='like'),
		d.tier,d.standing,d.outside,d.context,m.created_at,m.viewed_at IS NULL,
		iif(?3>0,(SELECT v.vector FROM media_vectors v WHERE v.media_id=m.id LIMIT 1),NULL)
		FROM drawn d JOIN media m ON m.id=d.id ORDER BY d.tier,d.use_count,d.last_used_at,d.turn`, args...)
	if err != nil {
		return nil, err
	}
	var tiers [4][]Base
	if _, err := database.Collect(rows, func(rows *sql.Rows) (Base, error) {
		var b Base
		var tier int
		var outside bool
		var settings, tags, refs, roles, muted, vector []byte
		if err := rows.Scan(&b.ID, &b.Prompt, &b.Caption, &tags, &b.Model, &settings, &b.ProjectID, &refs, &roles, &muted, &b.DreamLiked,
			&tier, &b.Standing, &outside, &b.hasContext, &b.created, &b.unopened, &vector); err != nil {
			return b, err
		}
		b.vector = items.DecodeVector(vector)
		_ = json.Unmarshal(tags, &b.Tags)
		_ = json.Unmarshal(refs, &b.References)
		_ = json.Unmarshal(roles, &b.Roles)
		_ = json.Unmarshal(muted, &b.Muted)
		if strings.TrimSpace(b.Prompt) == "" {
			b.Prompt = strings.TrimSpace(b.Caption)
		}
		if outside {
			// Its model and settings are another program's.
			b.Model = ""
		} else {
			b.Params = RequestOf(settings, kind)
		}
		tiers[tier] = append(tiers[tier], b)
		return b, nil
	}); err != nil {
		return nil, err
	}
	var ordered []Base
	for i, tier := range tiers {
		// Those gone on from keep their order; the unused of a tier are as good as each other, so they spread.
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
func blended(bases []Base) []Base {
	var with, without []Base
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
	out := make([]Base, 0, len(bases))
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

// BaseOf reads one item of a kind as new work builds on it: its prompt, model, settings and the
// references it was made from that are still there. Empty when the item is gone.
func BaseOf(ctx context.Context, tx *sql.Tx, account, id int64, kind string) (Base, error) {
	b := Base{ID: id}
	var settings, refs, roles, muted []byte
	err := tx.QueryRowContext(ctx, `SELECT m.prompt,m.model,m.settings,
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL)
		FROM media m WHERE m.id=? AND m.account_id=? AND m.kind=?`, id, account, kind).Scan(&b.Prompt, &b.Model, &settings, &refs, &roles, &muted)
	if errors.Is(err, sql.ErrNoRows) {
		return Base{}, nil
	}
	_ = json.Unmarshal(refs, &b.References)
	_ = json.Unmarshal(roles, &b.Roles)
	_ = json.Unmarshal(muted, &b.Muted)
	b.Params = RequestOf(settings, kind)
	return b, err
}

// RequestOf reads an item's settings as the request fields of a local job of the kind.
func RequestOf(settings []byte, kind string) map[string]any {
	var s provenance.Settings
	_ = json.Unmarshal(settings, &s)
	out := map[string]any{}
	for key, raw := range s.Fields(kind, provenance.ProviderRadiance) {
		var value any
		_ = json.Unmarshal(raw, &value)
		out[key] = value
	}
	if stack := StackOf(out["loras"]); len(stack) > 0 {
		out["loras"] = stack
	}
	return out
}

// Carried is what new work keeps from its source: its LoRAs, size and guidance. Steps always come
// from the model's record.
func Carried(params map[string]any) map[string]any {
	out := map[string]any{}
	for _, key := range []string{"loras", "size", "guidance_scale"} {
		if value, ok := params[key]; ok {
			out[key] = value
		}
	}
	return out
}

// farApart orders bases so each comes as far as it can from those before it: in what it shows (by
// its embedding), its model and the year and month it was made, with a lead for what was never
// opened. The first stays first.
func farApart(bases []Base) []Base {
	out := make([]Base, 0, len(bases))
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
			if !models[c.Model] {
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
		models[c.Model], months[monthOf(c.created)] = true, true
	}
	return out
}

// distance is how unlike two unit-length embeddings are, from 0 to 1; one missing counts as halfway.
func distance(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return .5
	}
	return min(1, max(0, 1-items.Dot(a, b)))
}

func monthOf(ms int64) string { return time.UnixMilli(ms).Format("2006-01") }
