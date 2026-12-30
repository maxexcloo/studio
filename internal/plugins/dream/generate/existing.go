package generate

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"time"

	librarytemplates "github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// comparison is a gallery image or liked clip made two or three ways with one seed, varying one
// thing; its project's limits bound every side. Clips take long to make, so theirs compare only two
// sides, with and without a LoRA or at two of its strengths.
func (b builder) comparison() (wire.Card, error) {
	clips := b.kind == "video"
	bases, err := learn.LikedBases(b.ctx, b.tx, b.account.ID, b.kind, "comparison", learn.BasePool, clips)
	if bases = b.usable(bases); err != nil {
		return wire.Card{}, err
	}
	for _, source := range bases {
		p, err := b.project(source.ProjectID)
		if err != nil {
			return wire.Card{}, err
		}
		models, available := b.models, b.available
		if clips {
			if source = b.remade(source, p); source.Model == "" {
				continue
			}
			models, available = []string{source.Model}, 2
		}
		axes := learn.ComparisonAxes(source, models, b.catalogue, p, b.learnt, b.rng)
		if clips {
			axes = slices.DeleteFunc(axes, func(x learn.Axis) bool { return x.Name == "cfg" || x.Name == "wording" })
		}
		if len(axes) == 0 {
			continue
		}
		x, sides := learn.DrawAxis(axes, available)
		for i, s := range sides {
			sides[i].Label = cmp.Or(s.Label, b.names[s.Model])
		}
		c := wire.Card{Format: "pair", Members: len(sides), Source: "comparison", Question: x.Question, Axis: x.Name, Subject: x.Subject, SourceID: &source.ID,
			Reason: x.Why(map[bool]string{false: "an image you ", true: "a clip you "}[clips]+source.Standing, b.learnt.LoRAs), Prompt: core.TrimPrompt(source.Prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		in := wire.Inputs{Sides: sides, SourceID: source.ID, Likes: source.Likes()}
		if clips {
			// Every side starts from the clip's own pictures and runs as long.
			in.References, in.Roles, in.Muted, in.Params = source.References, source.Roles, source.Muted, map[string]any{}
			if seconds, ok := source.Params["seconds"]; ok {
				in.Params["seconds"] = seconds
			}
			requests.ClipSettings(in.Params, b.cards[source.Model], 0)
		} else if x.Name == "model" {
			// Remember the source model so the writer adapts each other model's side to its own guide.
			b.draft.Source = source.Model
		} else if x.Name == "wording" {
			*b.draft = writer.Writing{Kind: b.kind, Model: source.Model, Source: c.Prompt, Change: learn.Reworded}
		}
		return wire.WithInputs(c, in), nil
	}
	return wire.Card{}, nil
}

// remade is a clip as a LoRA comparison makes it again: on its own model where that takes LoRAs,
// else with only its prompt and pictures on one its project allows that does and that starts, and
// ends where the clip does, on a picture. Its model is "" without one.
func (b builder) remade(clip learn.Base, p *wire.Project) learn.Base {
	needsStart := len(clip.References) > 0
	needsEnd := slices.Contains(clip.Roles, "end")
	if slices.Contains(b.models, clip.Model) && len(b.catalogue[clip.Model]) > 0 {
		if card, ok := b.cards[clip.Model]; !ok || (!needsStart || card.StartFrame) && (!needsEnd || card.EndFrame) {
			return clip
		}
	}
	models := slices.DeleteFunc(slices.Clone(b.models), func(m string) bool {
		return len(b.catalogue[m]) == 0 || p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, m) ||
			(needsStart && !b.cards[m].StartFrame) || (needsEnd && !b.cards[m].EndFrame) ||
			slices.ContainsFunc(clip.Roles, func(role string) bool {
				return role != "" && !(role == "start" && b.cards[m].StartFrame || role == "end" && b.cards[m].EndFrame)
			})
	})
	clip.Model, clip.Params = "", nil
	if len(models) > 0 {
		clip.Model = b.mix.Model(models, b.learnt.Scores, b.rng)
	}
	return clip
}

// seriesShare is the share of image turns that start a series from a liked image.
const seriesShare = .02

// series follows a gallery image's character through four moments of one outing (WriteSeries), on its
// model with its LoRAs, size and references.
func (b builder) series() (wire.Card, error) {
	if b.kind != "image" || b.settings.MixExisting == 0 || b.available < writer.SeriesLength || !turn(b.kindCount, seriesShare) {
		return wire.Card{}, nil
	}
	bases, err := learn.LikedBases(b.ctx, b.tx, b.account.ID, "image", "series", 20, true)
	if bases = b.usable(bases); err != nil || len(bases) == 0 {
		return wire.Card{}, err
	}
	source := bases[0]
	p, err := b.project(source.ProjectID)
	if err != nil {
		return wire.Card{}, err
	}
	in := wire.Inputs{Series: "One Outing", SourceID: source.ID, Model: source.Model, Likes: source.Likes(),
		Params: learn.Carried(source.Params), References: source.References}
	c := wire.Card{Format: "set", Members: writer.SeriesLength, Source: "series", SourceID: &source.ID, Reason: "One outing with a result you " + source.Standing,
		Prompt: core.TrimPrompt(source.Prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	*b.draft = writer.Writing{Kind: b.kind, Model: source.Model, Source: source.Prompt, Origin: source.ID, Mode: "recreate", Project: p,
		LoRAs: learn.Names(learn.StackOf(in.Params["loras"])), Known: b.learnt.LoRAs}
	return wire.WithInputs(c, in), nil
}

// existing revisits a gallery image on its model with its LoRAs and size, its prompt rewritten as a
// fresh scene, changes one for
// changeShare of image turns, or animates one; continueShareFor of clips extends a liked clip
// instead.
func (b builder) existing() (wire.Card, error) {
	if b.kind == "video" {
		if turn(b.kindCount, continueShareFor(b.settings.LongClips)) {
			if c, err := b.extend(0); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		if b.rng.Float64() < chatShare {
			if c, err := b.chatted(); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		if c, err := b.bridge(); err != nil || c.Prompt != "" {
			return c, err
		}
		return b.animate()
	}
	if turn(b.kindCount, changeShare) {
		if c, err := b.change(); err != nil || c.Prompt != "" {
			return c, err
		}
	}
	bases, err := learn.LikedBases(b.ctx, b.tx, b.account.ID, "image", "revisit", 20, true, b.savedSites()...)
	if bases = b.usable(bases); err != nil || len(bases) == 0 {
		return wire.Card{}, err
	}
	source := bases[0]
	p, err := b.project(source.ProjectID)
	if err != nil {
		return wire.Card{}, err
	}
	c := wire.Card{Source: "revisit", SourceID: &source.ID, Reason: "Revisiting a result you " + source.Standing, Prompt: core.TrimPrompt(source.Prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	// One from outside Studio brings no model of its own.
	model := source.Model
	if model == "" {
		model = b.mix.Model(b.models, b.learnt.Scores, b.rng)
	}
	in := wire.Inputs{SourceID: source.ID, Model: model, Likes: source.Likes(), Params: learn.Carried(source.Params), References: source.References}
	*b.draft = writer.Writing{Kind: b.kind, Model: model, Source: source.Prompt, Origin: source.ID, Mode: "revisit", Project: p,
		LoRAs: learn.Names(learn.StackOf(in.Params["loras"])), Known: b.learnt.LoRAs}
	return wire.WithInputs(c, in), nil
}

// changeShare is the share of Existing Work image turns that change an image.
const changeShare = 1. / 3

// continueShareFor is the share of Existing Work clips that extend a liked clip, scaling with the
// account's Long Clips preference so longer videos are built through fresh continuations rather
// than looping rolling windows.
func continueShareFor(longClips string) float64 {
	switch longClips {
	case "off":
		return .1
	case "often":
		return .4
	default:
		return .25
	}
}

// change applies a Library change template to a gallery image: an edit on a model whose card
// edits pictures, with the image as its reference, or else, where the template allows, a
// recreation on the image's own model with its seed and settings. The writer applies the change to
// the image's prompt; without one, the change is named after the prompt.
func (b builder) change() (wire.Card, error) {
	if b.kind != "image" || b.provider != provenance.ProviderRadiance {
		return wire.Card{}, nil
	}
	templates, err := librarytemplates.List(b.ctx, b.s.Store, b.account, "change")
	// Dream picks among the templates an administrator has reviewed.
	// Its own draw stands in for Pick for Me.
	templates = slices.DeleteFunc(templates, func(t librarytemplates.Template) bool { return t.Unreviewed || t.Pick })
	if err != nil || len(templates) == 0 {
		return wire.Card{}, err
	}
	bases, err := learn.LikedBases(b.ctx, b.tx, b.account.ID, "image", "change", 20, false)
	if bases = b.usable(bases); err != nil {
		return wire.Card{}, err
	}
	for _, source := range bases {
		p, err := b.project(source.ProjectID)
		if err != nil {
			return wire.Card{}, err
		}
		allowed := func(model string) bool {
			return p == nil || len(p.Constraints.Models) == 0 || slices.Contains(p.Constraints.Models, model)
		}
		editors := slices.DeleteFunc(slices.Clone(b.models), func(m string) bool { return !b.cards[m].Edit || !allowed(m) })
		recreates := slices.Contains(b.models, source.Model) && allowed(source.Model)
		for _, i := range b.rng.Perm(len(templates)) {
			template := templates[i]
			in := wire.Inputs{SourceID: source.ID, Likes: source.Likes(), Change: template.Name}
			reason := "Editing an image you " + source.Standing + ": "
			switch {
			case len(editors) > 0 && template.Allows("edit"):
				in.Mode, in.Model, in.References = "edit", b.mix.Model(editors, b.learnt.Scores, b.rng), []int64{source.ID}
				if size, ok := source.Params["size"]; ok {
					in.Params = map[string]any{"size": size}
				}
			case recreates && template.Allows("recreate"):
				in.Mode, in.Model, in.References, in.Params = "recreate", source.Model, source.References, learn.Carried(source.Params)
				if seed, ok := source.Params["seed"]; ok {
					in.Params["seed"] = seed
				}
				reason = "Recreating an image you " + source.Standing + ": "
			default:
				continue
			}
			direction, err := template.Direction(b.ctx, b.s.Store, b.account, in.Mode, b.rng)
			if err != nil {
				return wire.Card{}, err
			}
			if in.Mode == "recreate" {
				if shape, words := template.Shape(b.cards[in.Model], b.provider); shape.Size != "" {
					in.Params["size"] = shape.Size
					// First, as the writer is shown only the start of a long template.
					direction = words + " " + direction
				}
			}
			c := wire.Card{Source: "change", SourceID: &source.ID, Reason: reason + template.Name,
				Prompt: core.TrimPrompt(source.Prompt) + "\nChange: " + core.Sentence(template.Description)}
			if p != nil {
				c.ProjectID = &p.ID
			}
			*b.draft = writer.Writing{Kind: b.kind, Model: in.Model, Change: direction, Source: source.Prompt, Origin: source.ID, Mode: in.Mode,
				LoRAs: learn.Names(learn.StackOf(in.Params["loras"])), Known: b.learnt.LoRAs}
			return wire.WithInputs(c, in), nil
		}
	}
	return wire.Card{}, nil
}

// remasterShare is the share of video turns that remaster a liked clip while one qualifies.
const remasterShare = .1

// remaster remakes a liked clip from its own start frame on a model of a stronger tier, or
// one framing it at least remasterScale times larger; never a downgrade. With Draft First, clips
// liked in Dream this past week on a quick model go first, without waiting for a turn.
func (b builder) remaster() (wire.Card, error) {
	due := turn(b.kindCount, remasterShare)
	if b.kind != "video" || !due && !b.settings.DraftFirst {
		return wire.Card{}, nil
	}
	c, model, err := b.remake(due, 0)
	if c.Prompt != "" {
		*b.draft = writer.Writing{Source: model, Excluded: b.steering.Phrases()}
	}
	return c, err
}

// remake is the remaster of a liked clip and the model that made the clip: of any when due, else of
// one that Draft First remakes at once, or only of the clip named.
//
// A picture is remastered once, whichever of its clips was liked, and not while it rests from a love
// pair or comparison (RetakeRest); a draft Draft First remakes at once waits for neither, as its
// remake is the clip they asked for.
func (b builder) remake(due bool, clipID int64) (wire.Card, string, error) {
	since := int64(math.MaxInt64)
	if b.settings.DraftFirst {
		since = time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	}
	rested := strconv.FormatInt(time.Now().Add(-learn.RetakeRest).UnixMilli(), 10)
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.width,m.height,
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL),
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL),
		EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND dm.choice='like' AND c.decided_at>=?2) AS recent,
		`+learn.OpeningOf("m.job_id")+` IN `+learn.Retaken("'love','comparison'", rested)+` AS resting
		FROM media m
		WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!='' AND m.action!='video-edit'
		AND (?3=0 OR m.id=?3) AND EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL)
		AND NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NULL)
		AND (m.verdict='star' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='like'))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND (c.source_id=m.id AND c.source='remaster'
			OR c.source='remaster' AND EXISTS(SELECT 1 FROM dream_jobs d WHERE d.card_id=c.id AND d.job_id=m.job_id)))
		AND `+learn.OpeningOf("m.job_id")+` NOT IN `+learn.Retaken("'remaster'", "0")+`
		ORDER BY recent DESC,resting,m.verdict='star' DESC,random() LIMIT 100`, b.account.ID, since, clipID)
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
		recent        bool
		resting       bool
	}
	clips, err := database.Collect(rows, func(rows *sql.Rows) (clip, error) {
		var c clip
		var refs, roles, muted []byte
		err := rows.Scan(&c.id, &c.prompt, &c.model, &c.width, &c.height, &refs, &roles, &muted, &c.projectID, &c.recent, &c.resting)
		_ = json.Unmarshal(refs, &c.refs)
		_ = json.Unmarshal(roles, &c.roles)
		_ = json.Unmarshal(muted, &c.muted)
		return c, err
	})
	if err != nil {
		return wire.Card{}, "", err
	}
	for _, clip := range clips {
		if draft := clip.recent && b.shapes[clip.model].Quick; core.Excluded(clip.prompt, b.steering.Phrases()) || !draft && (!due || clip.resting) {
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
