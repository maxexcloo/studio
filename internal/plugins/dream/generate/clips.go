package generate

import (
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// bridge animates from a liked image to a liked edit of it, on a video model whose
// card starts and ends on a picture; neither picture may have been animated already.
func (b builder) bridge() (wire.Card, error) {
	keyframes := b.keyframes()
	if len(keyframes) == 0 {
		return wire.Card{}, nil
	}
	// CROSS JOIN keeps the order, as SQLite otherwise walks the account's media for each card.
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,c.source_id,m.prompt,x.prompt,c.project_id FROM dream_cards c CROSS JOIN dream_members dm ON dm.card_id=c.id
		CROSS JOIN media m ON m.id=dm.media_id CROSS JOIN media x ON x.id=c.source_id
		WHERE c.account_id=?1 AND m.account_id=?1 AND c.source='change' AND c.inputs->>'mode'='edit' AND dm.choice='like'
		AND m.deleted_at IS NULL AND m.hidden=0 AND x.deleted_at IS NULL AND m.prompt!=''
		AND `+learn.Unanimated("m.id")+` AND `+learn.Unanimated("x.id")+`
		ORDER BY random() LIMIT 20`, b.account.ID)
	if err != nil {
		return wire.Card{}, err
	}
	type pair struct {
		edit, source         int64
		prompt, sourcePrompt string
		projectID            *int64
	}
	candidates, err := database.Collect(rows, func(rows *sql.Rows) (p pair, err error) {
		return p, rows.Scan(&p.edit, &p.source, &p.prompt, &p.sourcePrompt, &p.projectID)
	})
	if err != nil {
		return wire.Card{}, err
	}
	for _, item := range candidates {
		if core.Excluded(item.prompt, b.steering.Phrases()) || core.Excluded(item.sourcePrompt, b.steering.Phrases()) {
			continue
		}
		c, err := b.between(keyframes, item.source, item.edit, item.prompt, item.projectID, "Animating from an image you liked to your liked edit of it", "Animating an image you liked")
		if err != nil || c.Prompt != "" {
			return c, err
		}
	}
	return wire.Card{}, nil
}

// keyframes are the video models whose card starts and ends on a picture.
func (b builder) keyframes() []string {
	return slices.DeleteFunc(slices.Clone(b.models), func(m string) bool { return !b.cards[m].EndFrame })
}

// between is a clip from one picture, its source, to another, whose prompt it starts from, on one of
// models its project allows, or none where it allows none. The motion writer joins them only where
// something happens in between (writer.WriteClip); alone is the card's reason where it doesn't.
func (b builder) between(models []string, start, end int64, prompt string, projectID *int64, reason, alone string) (wire.Card, error) {
	p, err := b.project(projectID)
	if err != nil {
		return wire.Card{}, err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
	}
	if len(models) == 0 {
		return wire.Card{}, nil
	}
	c := wire.Card{Source: "animate", SourceID: &start, Reason: reason, Prompt: core.TrimPrompt(prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	c.Clip = wire.ClipWriting{Opening: start, Closing: end, Alone: alone}
	return wire.WithInputs(c, wire.Inputs{SourceID: start, Model: b.mix.Model(b.drafts(models), b.learnt.Scores, b.rng),
		References: []int64{start, end}, Roles: []string{"start", "end"}}), nil
}

// chatted animates an image liked or kept in a recent chat, or joins two of one chat, where the chat
// says what happens (motion.Brief.ChatLed). It makes nothing while Chat is off.
func (b builder) chatted() (wire.Card, error) {
	bases, err := b.chatBases()
	if err != nil || len(bases) == 0 {
		return wire.Card{}, err
	}
	if b.rng.Float64() < bridgeShare {
		if c, err := b.sequence(bases); err != nil || c.Prompt != "" {
			return c, err
		}
	}
	return b.animating(bases, " in a recent chat")
}

// chatBases are the images of recent chats a clip may start from, the least used first: those liked,
// kept or collected, and never animated.
func (b builder) chatBases() ([]learn.Base, error) {
	if b.s == nil {
		return nil, nil
	}
	chats, err := b.s.Chats().RecentConversations(b.ctx, b.tx, b.account.ID, time.Now().Add(-recentChat).UnixMilli(), recentChats)
	if err != nil || len(chats) == 0 {
		return nil, err
	}
	ids := make([]string, len(chats))
	for i, c := range chats {
		ids[i] = c.ID
	}
	bases, err := learn.BasesIn(b.ctx, b.tx, b.account.ID, "image", "animate", learn.BasePool, true, ids)
	return b.usable(slices.DeleteFunc(bases, func(x learn.Base) bool { return x.Standing == learn.MadeStanding })), err
}

// sequence joins an image of a chat to the next one there made from it (learn.Base.Follows), on a
// model that starts and ends on a picture.
func (b builder) sequence(bases []learn.Base) (wire.Card, error) {
	keyframes := b.keyframes()
	if len(keyframes) == 0 {
		return wire.Card{}, nil
	}
	for _, start := range bases {
		var end learn.Base
		for _, x := range bases {
			if x.Chat == start.Chat && x.ID > start.ID && (end.ID == 0 || x.ID < end.ID) && x.Follows(start) {
				end = x
			}
		}
		if end.ID == 0 {
			continue
		}
		standing := start.Standing
		if end.Standing != standing {
			standing = "kept"
		}
		c, err := b.between(keyframes, start.ID, end.ID, end.Prompt, start.ProjectID, "Animating from one image you "+standing+" in a recent chat to the next made from it", "Animating an image you "+standing+" in a recent chat")
		if err != nil || c.Prompt != "" {
			return c, err
		}
	}
	return wire.Card{}, nil
}

// continuation continues a clip kept or liked in Dream this past week until it reaches Target
// Length.
func (b builder) continuation() (wire.Card, error) {
	if b.kind != "video" || b.settings.TargetLength == 0 {
		return wire.Card{}, nil
	}
	return b.extend(b.settings.TargetLength)
}

// pacedContinuation is a continuation unless the latest clip was one, so a run of kept clips never
// holds back the pictures no clip was made from.
func (b builder) pacedContinuation() (wire.Card, error) {
	if b.kind != "video" {
		return wire.Card{}, nil
	}
	var latest string
	err := b.tx.QueryRowContext(b.ctx, `SELECT source FROM dream_cards WHERE account_id=? AND kind='video' AND source NOT IN ('love','saved') AND status NOT IN ('withdrawn','failed')
		ORDER BY id DESC LIMIT 1`, b.account.ID).Scan(&latest)
	if err != nil && !errors.Is(err, sql.ErrNoRows) || latest == "extend" {
		return wire.Card{}, err
	}
	return b.continuation()
}

// extend continues a liked clip from its last frame on its own model with its LoRAs and
// size, once per clip and never one already extended. With a target it takes only clips kept or
// liked in Dream this past week that are shorter than target seconds, an extension holding the clip
// it continues; with AutoLength, only such clips that aren't continuations themselves.
func (b builder) extend(target int) (wire.Card, error) {
	// A liked draft is remade instead, and that remake continued once liked.
	drafts := target != 0 && b.settings.DraftFirst
	var since int64
	if target != 0 {
		since = time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	}
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.settings,
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND m.origin NOT IN ('upload','share','import','civitai','reddit') AND m.action!='video-edit'
		AND (m.verdict='star' AND ?2=0 OR EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			WHERE dm.media_id=m.id AND (dm.choice='like' OR ?2>0 AND dm.choice='keep') AND coalesce(c.decided_at,0)>=?2))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='extend')
		AND NOT EXISTS(SELECT 1 FROM media e WHERE e.parent_id=m.id AND e.action='extend' AND e.deleted_at IS NULL)
		AND (?3=0 OR m.action!='extend') AND (?4<=0 OR m.duration<?4)
		AND (NOT ?5 OR NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='remaster' AND c.status NOT IN ('failed','withdrawn')))
		ORDER BY m.verdict='star' DESC,random() LIMIT 20`, b.account.ID, since, target == core.AutoLength, target, drafts)
	if err != nil {
		return wire.Card{}, err
	}
	clips, err := database.Collect(rows, func(rows *sql.Rows) (learn.Base, error) {
		var clip learn.Base
		var settings []byte
		err := rows.Scan(&clip.ID, &clip.Prompt, &clip.Model, &settings, &clip.ProjectID)
		clip.Params = learn.RequestOf(settings, "video")
		return clip, err
	})
	if err != nil {
		return wire.Card{}, err
	}
	for _, clip := range clips {
		if core.Excluded(clip.Prompt, b.steering.Phrases()) || !slices.Contains(b.models, clip.Model) {
			continue
		}
		if b.provider == provenance.ProviderRadiance && !b.cards[clip.Model].StartFrame {
			continue
		}
		if drafts {
			if remade, _, err := b.remake(false, clip.ID); err != nil {
				return wire.Card{}, err
			} else if remade.Prompt != "" {
				continue
			}
		}
		p, err := b.project(clip.ProjectID)
		if err != nil {
			return wire.Card{}, err
		}
		if p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, clip.Model) {
			continue
		}
		reason := "Extending a clip you liked"
		if target > 0 {
			reason = fmt.Sprintf("Continuing a clip you kept to %d seconds", target)
		}
		c := wire.Card{Source: "extend", SourceID: &clip.ID, Reason: reason, Prompt: core.TrimPrompt(clip.Prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		c.Clip = wire.ClipWriting{Opening: clip.ID}
		return wire.WithInputs(c, wire.Inputs{SourceID: clip.ID, Model: clip.Model, Params: learn.Carried(clip.Params)}), nil
	}
	return wire.Card{}, nil
}

// animate turns a gallery image into a clip, with its project's animation theme, on a
// video model its project allows, another than usual while exploring; an image whose project allows none is left. Without a writer the
// clip keeps the image's prompt and the theme's video line.
func (b builder) animate() (wire.Card, error) {
	c, err := b.animated(20)
	if err == nil && c.Prompt == "" {
		// The latest may all be images Taste or their project rules out, while older ones aren't.
		c, err = b.animated(-1)
	}
	return c, err
}

// animated is animate's clip from limit of the images it may animate, or all of them for -1.
func (b builder) animated(limit int) (wire.Card, error) {
	bases, err := learn.LikedBases(b.ctx, b.tx, b.account.ID, "image", "animate", limit, true, b.savedSites()...)
	if err != nil {
		return wire.Card{}, err
	}
	return b.animating(b.usable(bases), "")
}

// animating is a clip of the first of bases that can be animated, whose reason says where they are from.
func (b builder) animating(bases []learn.Base, from string) (wire.Card, error) {
	for _, source := range bases {
		p, err := b.project(source.ProjectID)
		if err != nil {
			return wire.Card{}, err
		}
		// Only a model that starts from a picture can animate one.
		models := slices.DeleteFunc(slices.Clone(b.models), func(m string) bool { return !b.cards[m].StartFrame })
		if len(models) == 0 {
			return wire.Card{}, nil
		}
		prompt := core.TrimPrompt(source.Prompt)
		var theme templates.Template
		if p != nil {
			if len(p.Constraints.Models) > 0 {
				models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
				if len(models) == 0 {
					continue
				}
			}
			if p.AnimationTheme != "" {
				if theme, err = b.theme(p.AnimationTheme); err != nil {
					return wire.Card{}, err
				}
				if theme.Video != "" {
					prompt = core.TrimPrompt(prompt + "\n" + theme.Video)
				}
			}
		}
		c := wire.Card{Source: "animate", SourceID: &source.ID, Reason: "Animating an image you " + source.Standing + from, Prompt: prompt}
		if p != nil {
			c.ProjectID = &p.ID
		}
		c.Clip = wire.ClipWriting{Opening: source.ID, Theme: theme.Instruction}
		c.Clip.Decided, c.Clip.Talk = theme.Decides()
		in := wire.Inputs{SourceID: source.ID, Model: b.mix.Model(b.drafts(models), b.learnt.Scores, b.rng), References: []int64{source.ID}}
		if b.exploring {
			if other := b.mix.Explore(models, in.Model, b.settings.Exploration, b.rng); other != "" {
				in.Model = other
				c.Reason += ": " + b.trying(other)
			}
		}
		// A clip without a project's theme sometimes tries a modifier ticked in the Animate menu.
		fitting := slices.DeleteFunc(slices.Clone(b.modifiers), func(t templates.Template) bool { return !t.Suits(b.cards[in.Model]) })
		if theme.Instruction == "" && len(fitting) > 0 && b.rng.Float64() < modifierShare {
			modifier := fitting[b.rng.IntN(len(fitting))]
			c.Clip.Modifier = modifier.Instruction
			c.Clip.Decided, c.Clip.Talk = modifier.Decides()
		}
		params := map[string]any{}
		if b.exploring && b.mix.LessLiked(in.Model) {
			c.Clip.Approach = lessLikedApproach
		}
		if b.steering.TraitLean("loras") >= 1 && (p == nil || !p.Constraints.NoLoRAs) {
			fitting := slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), func(name string) bool {
				return p != nil && !p.Constraints.Allows(name) || b.learnt.LoRAs.Conflict(nil, name, prompt) != ""
			})
			// LoRAs are offered to the motion writer rather than bolted onto the image blindly. What
			// comparisons taught steers the clip only while Dream's taste is on, and an experiment on a
			// less liked model chooses its own.
			var offered []wire.LoRA
			if c.Clip.Approach != "" {
				offered = b.experiment(in.Model, fitting, params)
			} else {
				if b.steering.On {
					learn.Prefer(params, in.Model, fitting, b.learnt, b.rng.Float64(), b.mix, b.rng)
				}
				offered = b.offer(in.Model, fitting, learn.StackOf(params["loras"]))
				delete(params, "loras")
			}
			if len(offered) > 0 {
				c.Clip.Offered, c.Clip.Known = offered, b.learnt.LoRAs
			}
		}
		if len(params) > 0 {
			in.Params = params
		}
		return wire.WithInputs(c, in), nil
	}
	return wire.Card{}, nil
}
