// Package writer has a text model write what Dream makes: ideas, changes to liked prompts and clips' motion. It
// reads what each writer should know and keeps what comes back on the card; what the model is told and how its
// reply is checked are in internal/llm (ideas, rewriting and motion).
package writer

import (
	"math/rand/v2"
	"slices"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
)

// Writing is what Dream plans for a card's writer. Template is the card's drafted prompt, which the
// written idea replaces; without one the card isn't made.
type Writing struct {
	Template, Kind, Model string
	// Aim is what an exploring idea explores ("a new concept"); basis is the liked prompt a taste
	// idea builds on.
	Aim, Basis string
	// Approach is how to treat a model whose results have been liked less, and strengths what the
	// Library says the model does best.
	Approach, strengths string
	LoRAs               []string
	Liked               []taste.Liked
	Project             *wire.Project
	Steering            []string
	// Notes are the latest things the person told Chat about their taste.
	Notes    []string
	Excluded []string
	// Avoided are explicit words and tags the account dislikes while Dream's taste is on.
	Avoided []string
	// Offered are LoRAs the writer may load up to two of where they suit the idea, about what the
	// Library says of each, and known what it knows of LoRAs, so two doing one job never stack.
	Offered []wire.LoRA
	about   map[string]string
	Known   loras.LoRAs
	// Far is an idea asked to go well beyond what they usually make.
	Far bool
	// Saved are the saved characters, whom a taste idea's people are unlike.
	Saved []string
	// Characters are the saved characters a project's idea shows people from.
	Characters []characters.Character
	// Recent are the account's latest idea prompts, which the written one must not repeat.
	Recent []string
	// Disliked are the titles of what they lately passed on, which the idea is chosen apart from; the
	// writer never sees them, as one shown such work copies it.
	Disliked []string
	Sources  []string
	// Change is what to change of a source prompt; mode is remake where that fixes a badly drawn image.
	Change, Source, Mode string
	// Origin is the item it builds on, and context where that came from (ContextOf).
	Origin  int64
	Context string
	// Shape, card, lean and OnCloud let WriteIdea fit the writer's chosen aspect ratio to the model;
	// sized is an idea that keeps its basis's size instead.
	Shape   requests.Shape
	Card    capability.Set
	Lean    taste.Steering
	OnCloud bool
	Sized   bool
}

// SoftDislikes lists the words and tags the account dislikes, by its own word or learnt, while Dream's taste is on.
func SoftDislikes(steering taste.Steering) []string {
	if !steering.On {
		return nil
	}
	return append(steering.Dislikes.IDs("words"), steering.Dislikes.IDs("tags")...)
}

func ClipTasteLines(steering taste.Steering, rng *rand.Rand, notes []taste.Note) []string {
	sampled := steering
	if rng != nil {
		sampled = steering.Sampled(rng, plugin.SampledTaste)
	}
	lines := sampled.Lines()
	for _, n := range notes {
		lines = append(lines, "Their note: "+n.Text)
	}
	return lines
}

// leads are the loaded LoRAs whose purpose decides what the idea shows (loras.LoRA.Leads).
func (w Writing) leads() []string {
	return slices.DeleteFunc(slices.Clone(w.LoRAs), func(name string) bool { return !w.Known.Of(name).Leads() })
}

// Fresh is the plan as the new idea's writer is given it.
func (w Writing) Fresh(a accounts.Account, guide string) ideas.Fresh {
	fresh := ideas.Fresh{Kind: w.Kind, Model: w.Model, Guide: guide, Strengths: w.strengths, Explicit: a.Access.Features["uncensoredModels"],
		Aim: w.Aim, Basis: w.Basis, Approach: w.Approach, LoRAs: described(w.LoRAs, w.about), Offered: described(learn.Names(w.Offered), w.about), Leads: w.leads(),
		Liked: w.Liked, Steering: w.Steering, Notes: w.Notes, Excluded: w.Excluded, Avoided: w.Avoided, Far: w.Far, Saved: w.Saved,
		Characters: projects.Describe(w.Characters), Recent: w.Recent, Disliked: w.Disliked, Sources: w.Sources, Context: w.Context}
	if p := w.Project; p != nil {
		fresh.Project = &ideas.Project{Name: p.Name, Lines: p.Brief.Lines(), Context: p.Context(), Shows: p.Brief.Description + " " + p.Brief.Styles}
	}
	return fresh
}

// Applied is the plan as the writer of its change is given it.
func (w Writing) Applied(a accounts.Account, guide string) rewriting.Applied {
	return rewriting.Applied{Kind: w.Kind, Model: w.Model, Guide: guide, Strengths: w.strengths, Remake: w.Mode == "remake", Change: w.Change, Prompt: w.Source,
		Context: w.Context, LoRAs: described(w.LoRAs, w.about), Leads: w.leads(), Never: w.Excluded, Explicit: a.Access.Features["uncensoredModels"]}
}

// run is the kind of run the model's guide is read for, as one may cover images, edits and videos.
func (w Writing) run() target.GuideRun {
	return target.GuideRun{Kind: w.Kind}
}
