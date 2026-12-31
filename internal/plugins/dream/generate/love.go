package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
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
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// WriteLovePrompts writes a pending love card's members anew, each a moment of its own (moments) for a model its project allows,
// before MakeJobs runs, or says why the writer couldn't.
func (s *Service) WriteLovePrompts(ctx context.Context, a accounts.Account, c *wire.Card, selected []string, steering taste.Steering) error {
	if s.Assistant == nil || s.Radiance == nil || c.Kind != "image" || len(selected) == 0 {
		return nil
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if len(in.Prompts) >= c.Members {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, writer.WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	var p *wire.Project
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = (builder{s: s, tx: tx, ctx: ctx, account: a}).project(c.ProjectID)
		return err
	}); err != nil {
		return err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		selected = slices.DeleteFunc(slices.Clone(selected), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		if len(selected) == 0 {
			// MakeJobs refuses the card, as its project allows none of the models.
			return nil
		}
	}
	ctx, writers := radiance.WithWriters(ctx)
	written := make([]string, c.Members)
	sides := make([]wire.Side, c.Members)
	start := rand.IntN(len(selected))
	origin := ""
	if c.SourceID != nil {
		origin = s.writer.ContextOf(ctx, a.ID, *c.SourceID)
	}
	guides := make([]string, c.Members)
	if in.Ideas, err = s.writer.Moments(ctx, a, models, writer.Writing{Kind: c.Kind, Source: c.Prompt, Project: p, Excluded: steering.Phrases(), Context: origin}, writer.FreshGoal, c.Members); err != nil {
		return err
	}
	for i := range c.Members {
		target := selected[(start+i)%len(selected)]
		sides[i] = wire.Side{Model: target}
		if guides[i], err = libraryguides.Name(ctx, s.Store, a, radiance.Kin(models, target)); err != nil {
			return err
		}
		change := writer.FreshLead + in.Ideas[i].Prompt + p.Within()
		if written[i], err = s.writer.AdaptPrompt(ctx, a, models, c.Prompt, target, steering.Phrases(), change, origin); err != nil {
			return err
		}
	}
	in.Sides, in.Guides = sides, guides
	in.Prompts = written
	in.Writer = writers.Last()
	*c = wire.WithInputs(*c, in)
	return s.writer.SavePending(ctx, a.ID, c)
}

// WriteLoveClip starts a pending love pair of clips where the clip they liked did, on its pictures,
// model, LoRAs and size, and has the motion writer write the second take anew from the opening picture,
// so the takes differ by more than their seed, or says why it couldn't. Where the liked clip's model
// can't run now only its pictures carry over: another is drawn and the first take's prompt adapted to it.
// Each take is labelled by what sets it apart, and the card's reason says why there are two.
func (s *Service) WriteLoveClip(ctx context.Context, a accounts.Account, c *wire.Card, selected []string, cards map[string]capability.Set, seconds int, longClips string, lean learn.Leaning) error {
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.SourceID == nil || len(in.Prompts) >= c.Members {
		return nil
	}
	steering, rng := lean.Steering, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	var liked learn.Base
	var notes []taste.Note
	var p *wire.Project
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if liked, err = learn.BaseOf(ctx, tx, a.ID, *c.SourceID, "video"); err != nil {
			return err
		}
		if steering.On {
			notes, _ = s.Taste().Notes(ctx, tx, a.ID, writer.ShownNotes)
		}
		if p, err = (builder{s: s, tx: tx, ctx: ctx, account: a}).project(c.ProjectID); err != nil {
			return err
		}
		models := selected
		if p != nil && len(p.Constraints.Models) > 0 {
			models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		}
		if len(liked.References) > 0 {
			models = requests.Framed(models, cards, liked.Roles)
		}
		if slices.Contains(models, liked.Model) {
			in.Model, in.Params = liked.Model, learn.Carried(liked.Params)
			return nil
		}
		if in.Model, in.Params = "", nil; len(models) == 0 {
			return nil
		}
		m, err := learn.ReadMix(ctx, tx, a.ID, "video")
		m.Lean = lean
		in.Model = m.Model(models, nil, rng)
		return err
	}); err != nil {
		return err
	}
	in.References, in.Roles, in.Muted = liked.References, liked.Roles, liked.Muted
	if *c = wire.WithInputs(*c, in); in.Model == "" {
		// MakeJobs refuses the card, as no model can run it.
		return nil
	}
	ctx, writers := radiance.WithWriters(ctx)
	first := *c
	if in.Model != liked.Model {
		if err := s.writer.WriteRemasterPrompt(ctx, a, &first, liked.Model, steering.Phrases()); err != nil {
			return err
		}
	}
	// Write take 2 on a copy of the inputs so rolling a long clip never leaks seconds onto take 1.
	takeIn := in
	takeIn.Params = maps.Clone(in.Params)
	take := wire.WithInputs(*c, takeIn)
	take.Clip = wire.ClipWriting{
		Excluded: steering.Phrases(),
		Taste:    writer.ClipTasteLines(steering, rng, notes),
		Avoided:  writer.SoftDislikes(steering),
		Context:  p.Context(),
	}
	if len(in.References) > 0 {
		take.Clip.Opening = in.References[0]
	}
	// A new take of a clip between two pictures still ends on the second.
	if i := slices.Index(in.Roles, "end"); i >= 0 && i < len(in.References) {
		take.Clip.Closing = in.References[i]
	}
	if err := s.writer.WriteClip(ctx, a, &take, cards, seconds, longClips); err != nil && s.Assistant != nil && s.Radiance != nil {
		return err
	}
	var written wire.Inputs
	_ = json.Unmarshal(take.Inputs, &written)
	in.Sides = []wire.Side{{Label: "Another Seed"}, {Label: "Second Seed"}}
	c.Reason = "Growing a clip you liked on two more seeds"
	if len(written.Ideas) > 0 {
		in.Ideas, in.Guides = []provenance.PromptStep{{}, written.Ideas[0]}, append([]string{""}, written.Guides...)
		in.Prompts = []string{first.Prompt, take.Prompt}
		in.Writer = writers.Last()
		in.Sides[1].Label = "New Take"
		c.Reason = "Growing a clip you liked: another seed and a new take"
		if length, ok := core.Number(written.Params["seconds"]); ok {
			in.Sides[1].Params = map[string]any{"seconds": written.Params["seconds"]}
			if had, ok := core.Number(liked.Params["seconds"]); ok && had > 0 {
				in.Sides[0].Params = map[string]any{"seconds": liked.Params["seconds"]}
				if length != had {
					in.Sides[1].Label = fmt.Sprintf("New Take · %gs", length)
				}
				if length > had {
					in.Sides[1].Label = fmt.Sprintf("Longer Take · %gs", length)
					c.Reason = "Growing a clip you liked: another seed and a longer take"
				}
			}
		}
	}
	if in.Model != liked.Model {
		c.Reason += ", on " + modelnames.Of(ctx, s.Store.Models, in.Model)
	}
	*c = wire.WithInputs(*c, in)
	return s.writer.SavePending(ctx, a.ID, c)
}
