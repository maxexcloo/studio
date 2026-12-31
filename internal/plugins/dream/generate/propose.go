// Package generate drafts Dream's cards and turns them into jobs.
package generate

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// deckOrder lists the mix categories furthest below their share of the recent deck first. Videos
// cost much more time per comparison, so their comparison share scales down while keeping user
// ratios intact (0 stays 0; 100% comparison stays comparison).
func deckOrder(counts map[string]int, kind string, p wire.Personal) []string {
	comp := p.MixComparisons
	if kind == "video" && comp > 0 && p.MixNew+p.MixExisting > 0 {
		comp = max(1, comp/4)
	}
	mix := map[string]int{"new": p.MixNew, "comparison": comp, "existing": p.MixExisting}
	sum := float64(mix["new"] + mix["comparison"] + mix["existing"])
	total := float64(counts["new"] + counts["comparison"] + counts["existing"])
	deficit := func(kind string) float64 {
		have := 0.0
		if total > 0 {
			have = float64(counts[kind]) / total
		}
		return float64(mix[kind])/sum - have
	}
	order := slices.DeleteFunc([]string{"new", "comparison", "existing"}, func(kind string) bool { return mix[kind] == 0 })
	slices.SortStableFunc(order, func(a, b string) int {
		switch da, db := deficit(a), deficit(b); {
		case da > db:
			return -1
		case da < db:
			return 1
		}
		return mix[b] - mix[a]
	})
	return order
}

// turn spreads a share of turns evenly: it is true for about share of consecutive values of n.
func turn(n int, share float64) bool {
	return math.Floor(float64(n+1)*share) > math.Floor(float64(n)*share)
}

// exploreShare is how often new ideas explore, following how well explored ideas are liked against
// learnt ones (accepted ideas count for neither): most ideas build on what they made and liked, and
// a minority are new concepts. Familiar and exploratory levels meet the balanced share halfway
// from its low and high bounds.
func exploreShare(ctx context.Context, tx *sql.Tx, account int64, exploration string) (float64, error) {
	const start, low, high = .35, .2, .55
	rates := map[bool][2]float64{}
	rows, err := tx.QueryContext(ctx, `SELECT c.source='explore',
		count(CASE WHEN EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='like') THEN 1 END),count(*)
		FROM (SELECT * FROM dream_cards WHERE account_id=? AND status='decided' AND source IN ('explore','taste','project','steer')
		AND (pass_reason='' OR pass_reason IN ('taste','skip')) ORDER BY id DESC LIMIT 200) c
		WHERE NOT EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='keep')
			OR EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='like') GROUP BY 1`, account)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var explored bool
		var kept, total float64
		if err := rows.Scan(&explored, &kept, &total); err != nil {
			return 0, err
		}
		rates[explored] = [2]float64{kept, total}
	}
	rate := func(explored bool) float64 { return (rates[explored][0] + 1) / (rates[explored][1] + 2) }
	share := min(high, max(low, start*rate(true)/rate(false)))
	switch exploration {
	case "familiar":
		share = (share + low) / 2
	case "exploratory":
		share = (share + high) / 2
	}
	return share, rows.Err()
}

func (s *Service) Propose(ctx context.Context, a accounts.Account, state wire.AccountState, kind string, provider provenance.Provider, models, cloud []string,
	cards map[string]capability.Set, available int, catalogue map[string][]string, families map[string]string,
	fits func(model string, stack []string) bool, shapes map[string]requests.Shape, lean learn.Leaning, full func(source string) bool, before wire.Card) (wire.Card, error) {
	// before is the card written ahead that a new one would run in place of: only the cards that go
	// first are drafted then, and of those only More Like This builds on liked prompts.
	firstOnly := before.ID != 0
	ctx, writers := radiance.WithWriters(ctx)
	steering := !firstOnly
	if firstOnly {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM dream_steers WHERE account_id=? AND remaining>0)", a.ID).Scan(&steering)
		}); err != nil {
			return wire.Card{}, err
		}
	}
	var prompts []taste.Liked
	var err error
	if steering {
		if prompts, err = s.Taste().Inspiration(ctx, lean.Facts, a.ID, "dream"); err != nil {
			return wire.Card{}, err
		}
	}
	var modifiers []templates.Template
	if kind == "video" {
		if modifiers, err = s.modifiers(ctx, a); err != nil {
			return wire.Card{}, err
		}
	}
	// Read here, as the Library's names are not the draft's transaction's to read.
	names := map[string]string{}
	for _, model := range models {
		names[model] = modelnames.Of(ctx, s.Store.Models, model)
	}
	distilled, guidance := map[string]bool{}, map[string]float64{}
	for model, sh := range shapes {
		distilled[model] = sh.Distilled
	}
	for model, card := range cards {
		guidance[model] = card.Guidance
	}
	// The card is drafted in a read, which may take a while over a large gallery, and written
	// afterwards only if Dream's state hasn't changed meanwhile. Anything the writer can't
	// write gives way once to what needs no writing (skipNew).
	var c wire.Card
	var dropSteers bool
	var draft writer.Writing
	var failure error
	for skipNew := false; ; skipNew = true {
		c, dropSteers, draft = wire.Card{}, false, writer.Writing{}
		err = s.Store.Read(ctx, func(tx *sql.Tx) error {
			current, err := s.ReadState(ctx, tx, a)
			if err != nil {
				return err
			}
			if current.Stopped() || current.Version != state.Version {
				return core.ErrConflict
			}
			b := builder{s: s, tx: tx, ctx: ctx, account: a, settings: current.Effective, kind: kind, provider: provider,
				models: models, cloud: cloud, cards: cards, names: names, available: available, prompts: prompts, modifiers: modifiers, listed: catalogue, shapes: shapes, steering: lean.Steering,
				learnt: learn.Learnt{Families: families, Fits: fits, Distilled: distilled, Guidance: guidance, Reword: s.Assistant != nil && !skipNew}, dropSteers: &dropSteers, draft: &draft,
				rng: rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))}
			if err := tx.QueryRowContext(ctx, `SELECT count(*),count(CASE kind WHEN ? THEN 1 END) FROM dream_cards WHERE account_id=?`, kind, a.ID).
				Scan(&b.count, &b.kindCount); err != nil {
				return err
			}
			if b.learnt.Scores, err = learn.AxisScores(ctx, tx, a.ID, s.Compare(), 0); err != nil {
				return err
			}
			if b.learnt.Subjects, b.learnt.Spread, err = learn.SubjectRecords(ctx, tx, a.ID); err != nil {
				return err
			}
			if b.learnt.LoRAs, err = loras.Read(ctx, tx); err != nil {
				return err
			}
			if b.learnt.Own, err = learn.OwnLoRAs(ctx, tx, a.ID); err != nil {
				return err
			}
			b.catalogue = learn.Suited(catalogue, b.learnt.LoRAs)
			if b.mix, err = learn.ReadMix(ctx, tx, a.ID, kind); err != nil {
				return err
			}
			if b.mix.Added, err = modelrecords.Added(ctx, tx); err != nil {
				return err
			}
			if err = s.learn.KeepRun(ctx, tx, a.ID, kind, &b.mix); err != nil {
				return err
			}
			b.mix.Lean = lean
			b.learnt.Poor = func(model string) bool { return b.mix.Judged["model:"+model].Poor() }
			if err = s.quality.SteerByQuality(ctx, tx, a.ID, &b.mix); err != nil {
				return err
			}
			// More Like This, series, continuations and remasters take their turns before the mix
			// while the feed has room. A mix category with no room is skipped.
			steered, series := b.steered, b.series
			if skipNew {
				none := func() (wire.Card, error) { return wire.Card{}, nil }
				steered, series = none, none
			}
			firsts := []func() (wire.Card, error){steered, series, b.pacedContinuation, b.remaster}
			// A draft is remade in full before it would be continued.
			if b.settings.DraftFirst {
				firsts = []func() (wire.Card, error){steered, series, b.remaster, b.pacedContinuation}
			}
			// A clip written without a picture gives way to an image they like, as a new clip does.
			if before.Pictureless() {
				firsts = append(firsts, b.animate)
			}
			for _, first := range firsts {
				if full("") {
					break
				}
				if c, err = first(); err != nil {
					return err
				}
				if c.Prompt != "" {
					if c.Source == "steer" {
						if err := b.history(&draft); err != nil {
							return err
						}
					} else if c.Source == "series" {
						draft.Excluded = b.steering.Phrases()
					}
					b.finish(&c)
					return nil
				}
			}
			if firstOnly {
				return ErrNothing
			}
			counts := map[string]int{}
			rows, err := tx.QueryContext(ctx, `SELECT source FROM dream_cards WHERE account_id=? AND kind=? AND source NOT IN ('love','character','saved') AND status!='withdrawn'
				ORDER BY id DESC LIMIT 50`, a.ID, kind)
			if err != nil {
				return err
			}
			for rows.Next() {
				var source string
				if err := rows.Scan(&source); err != nil {
					rows.Close()
					return err
				}
				counts[core.Category(source)]++
			}
			if err := errors.Join(rows.Err(), rows.Close()); err != nil {
				return err
			}
			nothing := ErrNothing
			for _, group := range deckOrder(counts, kind, current.Effective) {
				if full(group) || skipNew && (group == "new" || group == "existing" && kind == "image") {
					continue
				}
				switch group {
				case "new":
					c, err = b.idea()
				case "comparison":
					c, err = b.comparison()
				case "existing":
					c, err = b.existing()
				}
				if err != nil {
					return err
				}
				if c.Prompt != "" && c.Members > available {
					nothing = ErrTight
				} else if c.Prompt != "" {
					if c.Source == "change" || c.Source == "revisit" || c.Source == "series" || c.Axis == "wording" {
						draft.Excluded = b.steering.Phrases()
					} else if c.Source == "comparison" && c.Axis == "model" && c.Kind == "image" {
						draft.Excluded = b.steering.Phrases()
					} else if c.Source != "explore" && c.Source != "taste" && c.Source != "project" {
						draft = writer.Writing{}
					} else if err := b.history(&draft); err != nil {
						return err
					}
					b.finish(&c)
					return nil
				}
			}
			// With nothing else to make, a continuation needn't take turns.
			if !full("") {
				if c, err = b.continuation(); err != nil {
					return err
				}
				if c.Prompt != "" {
					draft = writer.Writing{}
					b.finish(&c)
					return nil
				}
			}
			return nothing
		})
		if errors.Is(err, ErrNothing) && skipNew {
			return wire.Card{}, Unwritten(failure)
		}
		if err != nil {
			return wire.Card{}, err
		}
		// The writer runs between the read and the write, before the card claims a model.
		failure = s.writeCard(ctx, a, &c, draft)
		if failure == nil {
			break
		}
		// One the writer can't write uses its turn, so More Like This never holds Dream on it.
		if c.Source == "steer" && errors.Is(failure, radiance.ErrUnusable) {
			if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, `UPDATE dream_steers SET remaining=remaining-1 WHERE account_id=?`, a.ID)
				return err
			}); err != nil {
				return wire.Card{}, err
			}
		}
		if firstOnly {
			return wire.Card{}, ErrNothing
		}
		if skipNew {
			return wire.Card{}, Unwritten(failure)
		}
	}
	if c.Kind == "video" && c.Source == "remaster" {
		// One that can't be adapted keeps its prompt, as the clip they liked was made from it.
		_ = s.writer.WriteRemasterPrompt(ctx, a, &c, draft.Source, draft.Excluded)
	} else if c.Kind == "video" && c.Source != "comparison" {
		if err := s.writer.WriteClip(ctx, a, &c, cards, state.Work.VideoSeconds, state.Effective.LongClips); err != nil &&
			(c.Source == "extend" || (c.Source == "animate" && s.Assistant != nil)) {
			// Never queue an unwritten extend card or a static image-prompt animate card when a writer is active.
			if firstOnly {
				return wire.Card{}, ErrNothing
			}
			return wire.Card{}, ErrUnwritten
		}
	}
	c.WroteBy(writers)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		current, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		if current.Stopped() || current.Version != state.Version {
			return core.ErrConflict
		}
		// Undo may have taken back the clip while its remake or continuation was written.
		if c.Source == "remaster" || c.Source == "extend" {
			var hidden bool
			if err := tx.QueryRowContext(ctx, "SELECT hidden FROM media WHERE id=?", c.SourceID).Scan(&hidden); err != nil || hidden {
				return cmp.Or(err, core.ErrConflict)
			}
		}
		if dropSteers {
			if _, err := tx.ExecContext(ctx, `DELETE FROM dream_steers WHERE account_id=?`, a.ID); err != nil {
				return err
			}
		}
		if c.Source == "steer" {
			if _, err := tx.ExecContext(ctx, `UPDATE dream_steers SET remaining=remaining-1 WHERE account_id=?`, a.ID); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,axis,subject,kind,status,prompt,reason,source_id,created_at,project_id,provider,inputs)
			VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?) RETURNING id`, a.ID, c.Format, c.Members, c.Source, c.Question, c.Axis, c.Subject, c.Kind,
			c.Prompt, c.Reason, c.SourceID, c.CreatedAt, c.ProjectID, c.Provider, string(c.Inputs)).Scan(&c.ID)
	})
	return c, err
}

// writeCard has the writer write what a drafted card needs written, or says why it can't.
func (s *Service) writeCard(ctx context.Context, a accounts.Account, c *wire.Card, draft writer.Writing) error {
	draft.Context = s.writer.ContextOf(ctx, a.ID, draft.Origin)
	switch {
	case c.Axis == "wording":
		return s.writer.WriteWording(ctx, a, c, draft)
	case draft.Change != "":
		return s.writer.WriteChange(ctx, a, c, draft)
	case c.Source == "revisit":
		return s.writer.WriteMoments(ctx, a, c, draft, writer.FreshGoal, writer.FreshLead, 1)
	case c.Source == "series":
		return s.writer.WriteSeries(ctx, a, c, draft)
	case c.Source == "comparison" && c.Axis == "model" && c.Kind == "image":
		return s.writer.WriteComparisonPrompts(ctx, a, c, draft.Source, draft.Excluded)
	case draft.Template != "":
		return s.writer.WriteIdea(ctx, a, c, draft)
	}
	return nil
}

// cloudShare is how often a Radiance kind's new idea runs on a cloud model while the Cloud limit
// has room to spare.
const cloudShare = .1

// cloudPreferredShare is cloudShare while Taste leans to cloud results.
const cloudPreferredShare = .3

// modifierShare of the clips animated without a project's theme try a ticked Animate modifier.
const modifierShare = .25

// modifiers are the Animate modifiers the account ticked.
func (s *Service) modifiers(ctx context.Context, a accounts.Account) ([]templates.Template, error) {
	p, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil || p.Modifiers == nil {
		return nil, err
	}
	styles, err := templates.List(ctx, s.Store, a, "animate")
	var out []templates.Template
	for _, t := range styles {
		if t.Modifier && slices.Contains(*p.Modifiers, t.ID) {
			out = append(out, t)
		}
	}
	return out, err
}

// Shapes reads each model's tier and frame from its defaults, the frame from its card where the
// defaults name none. cards are the Radiance models' capabilities, none for a cloud provider.
func (s *Service) Shapes(ctx context.Context, a accounts.Account, kind string, provider provenance.Provider, models []string, cards map[string]capability.Set) map[string]requests.Shape {
	out := map[string]requests.Shape{}
	for _, model := range models {
		prepared, err := s.Queue.Prepare(ctx, a, jobs.Job{Kind: kind, Provider: provider, Model: model, Request: json.RawMessage(`{"prompt":"x"}`)})
		if err != nil {
			continue
		}
		var params map[string]any
		_ = json.Unmarshal(prepared.Request, &params)
		steps, _ := core.Number(params["num_inference_steps"])
		size, _ := params["size"].(string)
		width, height := radiance.Size(cmp.Or(size, cards[model].DefaultSize))
		rank := slices.Index(capability.Tiers, cards[model].Tier(int(steps)))
		out[model] = requests.Shape{Rank: rank, Width: width, Height: height,
			Quick: cards[model].Speed == settings.SpeedFast, Distilled: cards[model].Distilled(int(steps))}
	}
	return out
}

var ErrUnwritten = errors.New("Dream's idea writer wrote no usable idea")

// Unwritten is ErrUnwritten with why the writer failed, where that is known.
func Unwritten(cause error) error {
	if cause == nil {
		return ErrUnwritten
	}
	return fmt.Errorf("%w: %w", ErrUnwritten, cause)
}
