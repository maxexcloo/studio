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
	"time"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/modelnames"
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

// mixCards is how many of the latest pictures' cards the mix counts.
const mixCards = 50

// comparisonDue reports whether a comparison of two pictures is what keeps the share of pictures that
// Comparisons asks for, of all those the latest cards hold. All the rest are new ideas.
func comparisonDue(compared, all, share int) bool {
	return share > 0 && (compared+2)*100 <= share*(all+2) || share >= 100
}

// turns are what may be made next, what is due first: a new idea or, for pictures, a comparison. A clip is
// never compared, as that makes one the person has again.
func (b builder) turns(full func(source string) bool) ([]func() (wire.Card, error), error) {
	share := b.settings.MixComparisons
	if b.kind == "video" {
		share = 0
	}
	var out []func() (wire.Card, error)
	if share < 100 && !full("") {
		out = append(out, b.idea)
	}
	if share == 0 || full("comparison") {
		return out, nil
	}
	var compared, all int
	if err := b.tx.QueryRowContext(b.ctx, `SELECT coalesce(sum(iif(source='comparison',members,0)),0),coalesce(sum(members),0) FROM (SELECT source,members FROM dream_cards
		WHERE account_id=? AND kind='image' AND status!='withdrawn' ORDER BY id DESC LIMIT ?)`, b.account.ID, mixCards).Scan(&compared, &all); err != nil {
		return nil, err
	}
	if comparisonDue(compared, all, share) {
		return append([]func() (wire.Card, error){b.comparison}, out...), nil
	}
	return append(out, b.comparison), nil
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
	ctx, writers := asking.WithWriters(ctx)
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
	// afterwards only if Dream's state hasn't changed meanwhile.
	var c wire.Card
	var dropSteers bool
	var draft writer.Writing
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
			learnt: learn.Learnt{Families: families, Fits: fits, Distilled: distilled, Guidance: guidance}, dropSteers: &dropSteers, draft: &draft,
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
		b.learnt.Mix = &b.mix
		b.learnt.Poor = func(model string) bool { return b.mix.Judged["model:"+model].Poor() }
		if err = s.quality.SteerByQuality(ctx, tx, a.ID, &b.mix); err != nil {
			return err
		}
		// What they asked for goes before Dream's own ideas while the feed has room: More Like This, a
		// draft to remake in full (Draft First) and then a clip to continue (Target Length).
		firsts := []func() (wire.Card, error){b.steered, b.remaster, b.continuation}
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
				}
				b.finish(&c)
				return nil
			}
		}
		if firstOnly {
			return ErrNothing
		}
		nothing := ErrNothing
		makes, err := b.turns(full)
		if err != nil {
			return err
		}
		for _, make := range makes {
			if c, err = make(); err != nil {
				return err
			}
			if c.Prompt != "" && c.Members > available {
				nothing = ErrTight
			} else if c.Prompt != "" {
				switch {
				case c.Source != "explore" && c.Source != "taste" && c.Source != "project" && c.Source != "comparison":
					draft = writer.Writing{}
				default:
					if err := b.history(&draft); err != nil {
						return err
					}
				}
				b.finish(&c)
				return nil
			}
		}
		return nothing
	})
	if err != nil {
		return wire.Card{}, err
	}
	// The writer runs between the read and the write, before the card claims a model. What it can't write
	// isn't made, nor anything in its place: Dream tries again later.
	if err := s.writeCard(ctx, a, &c, draft); err != nil {
		// One the writer can't write uses its turn, so More Like This never holds Dream on it.
		if c.Source == "steer" && errors.Is(err, asking.ErrUnusable) {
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
		return wire.Card{}, Unwritten(err)
	}
	if c.Kind == "video" && c.Source == "remaster" {
		// One that can't be adapted keeps its prompt, as the clip they liked was made from it, and says so.
		if err := s.writer.WriteRemasterPrompt(ctx, a, &c, draft.Source, draft.Excluded); err != nil {
			var in wire.Inputs
			if json.Unmarshal(c.Inputs, &in) == nil {
				in.Unadapted = true
				c = wire.WithInputs(c, in)
			}
		}
	} else if c.Kind == "video" && c.Source != "comparison" {
		err := s.writer.WriteClip(ctx, a, &c, cards, state.Work.VideoSeconds, state.Effective.LongClips)
		switch {
		case err == nil:
		case c.Source != "extend" && (c.Source != "animate" || s.Assistant == nil):
			in := wire.ReadInputs(c.Inputs)
			in.Unscripted = true
			c = wire.WithInputs(c, in)
		default:
			// Never queue an unwritten extend card or a static image-prompt animate card when a writer is active.
			if c.Source == "extend" {
				s.uncontinued.Store(*c.SourceID, time.Now().Add(continueRest))
			}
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
	case draft.Template == "":
		return nil
	case c.Source != "comparison" || c.Axis != "model":
		return s.writer.WriteIdea(ctx, a, c, draft)
	}
	if err := s.writer.WriteIdea(ctx, a, c, draft); err != nil {
		return err
	}
	// The idea is written for the model it was drawn for, and each other's side to its own guide.
	return s.writer.WriteComparisonPrompts(ctx, a, c, draft.Model, draft.Excluded)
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
