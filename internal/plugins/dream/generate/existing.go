package generate

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// remaster remakes, with Draft First, the latest clip liked in Dream this past week that a quick model
// drafted: from its own start frame on a model of a stronger tier, or one framing it at least
// remasterScale times larger, never a downgrade. It is the clip they asked for, so without Draft First
// no clip is made again.
func (b builder) remaster() (wire.Card, error) {
	if b.kind != "video" || !b.settings.DraftFirst {
		return wire.Card{}, nil
	}
	c, model, err := b.remake(0)
	if c.Prompt != "" {
		*b.draft = writer.Writing{Source: model, Excluded: b.steering.Phrases()}
	}
	return c, err
}

// remake is the remaster of a liked draft and the model that made the draft, or only of the clip named.
// A picture is remastered once, whichever of its drafts was liked.
func (b builder) remake(clipID int64) (wire.Card, string, error) {
	since := time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.width,m.height,
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL),
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m
		WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!='' AND m.action!='video-edit'
		AND (?3=0 OR m.id=?3) AND EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL)
		AND NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NULL)
		AND EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND dm.choice='like' AND c.decided_at>=?2)
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND (c.source_id=m.id AND c.source='remaster'
			OR c.source='remaster' AND EXISTS(SELECT 1 FROM dream_jobs d WHERE d.card_id=c.id AND d.job_id=m.job_id)))
		AND `+learn.OpeningOf("m.job_id")+` NOT IN `+learn.Remastered+`
		ORDER BY m.verdict='star' DESC,random() LIMIT 100`, b.account.ID, since, clipID)
	if err != nil {
		return wire.Card{}, "", err
	}
	type clip struct {
		id            int64
		prompt, model string
		width, height int
		refs          []int64
		roles         []string
		muted         []int64
		projectID     *int64
	}
	clips, err := database.Collect(rows, func(rows *sql.Rows) (clip, error) {
		var c clip
		var refs, roles, muted []byte
		if err := rows.Scan(&c.id, &c.prompt, &c.model, &c.width, &c.height, &refs, &roles, &muted, &c.projectID); err != nil {
			return c, err
		}
		return c, errors.Join(json.Unmarshal(refs, &c.refs), json.Unmarshal(roles, &c.roles), json.Unmarshal(muted, &c.muted))
	})
	if err != nil {
		return wire.Card{}, "", err
	}
	for _, clip := range clips {
		if !b.shapes[clip.model].Quick || taste.Excluded(clip.prompt, b.steering.Phrases()) {
			continue
		}
		p, err := b.project(clip.projectID)
		if err != nil {
			return wire.Card{}, "", err
		}
		source, known := b.shapes[clip.model]
		needsEnd := slices.Contains(clip.roles, "end")
		var target string
		for _, model := range b.models {
			if model == clip.model || (p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, model)) {
				continue
			}
			if b.provider == provenance.ProviderRadiance && (!b.cards[model].StartFrame || (needsEnd && !b.cards[model].EndFrame)) {
				continue
			}
			if b.shapes[model].Remasters(source, known, clip.width, clip.height) {
				target = model
				break
			}
		}
		if target == "" {
			continue
		}
		c := wire.Card{Source: "remaster", SourceID: &clip.id, Reason: "Remastering a clip you liked on " + b.names[target], Prompt: core.TrimPrompt(clip.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return wire.WithInputs(c, wire.Inputs{SourceID: clip.id, Model: target, References: clip.refs, Roles: clip.roles, Muted: clip.muted}), clip.model, nil
	}
	return wire.Card{}, "", nil
}

// cardActions are what a card's results do to its source.
var cardActions = map[string]string{"animate": "animate", "extend": "extend", "remaster": "recreate"}
