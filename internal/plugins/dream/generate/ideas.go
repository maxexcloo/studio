package generate

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

var (
	ErrNothing = errors.New("Dream's mix has nothing to make")
	// ErrTight is ErrNothing where the mix has a card, but too large for what today allows.
	ErrTight  = fmt.Errorf("%w within today's allowance", ErrNothing)
	ErrLimits = errors.New("No configured Dream model meets the project's limits")
	ErrSource = errors.New("Dream couldn't read the last frame of the clip to continue")
	ErrLoRAs  = errors.New("A comparison's side would run without a LoRA it names")
	ErrSame   = errors.New("A comparison's sides would run the same request")
)

// steered is the next More Like This idea, while the account's steer lasts.
func (b builder) steered() (wire.Card, error) {
	if b.kind != "image" || b.available < 1 {
		return wire.Card{}, nil
	}
	var cardID, mediaID int64
	var prompt, model string
	err := b.tx.QueryRowContext(b.ctx, `SELECT s.card_id,s.media_id,m.prompt,m.model FROM dream_steers s JOIN media m ON m.id=s.media_id
		WHERE s.account_id=? AND s.remaining>0 AND m.deleted_at IS NULL`, b.account.ID).Scan(&cardID, &mediaID, &prompt, &model)
	if errors.Is(err, sql.ErrNoRows) {
		return wire.Card{}, nil
	}
	if err != nil {
		return wire.Card{}, err
	}
	if core.Excluded(prompt, b.steering.Phrases()) {
		*b.dropSteers = true
		return wire.Card{}, nil
	}
	if !slices.Contains(b.models, model) && len(b.models) > 0 {
		model = b.mix.Model(b.models, b.learnt.Scores, b.rng)
	}
	c := wire.Card{Source: "steer", SourceID: &mediaID, Reason: "More like a result you kept", Prompt: core.TrimPrompt(prompt)}
	*b.draft = writer.Writing{Template: c.Prompt, Kind: b.kind, Model: model, Basis: prompt, Origin: mediaID,
		Liked: b.liked(false, prompt), Known: b.learnt.LoRAs, Shape: b.shapes[model], Card: b.cards[model], Lean: b.steering}
	return wire.WithInputs(c, wire.Inputs{Steered: cardID, SourceID: mediaID, Model: model, Likes: []string{prompt}}), nil
}

// clipProjectShare is how often a new clip that doesn't explore follows a project's brief, without a
// picture to open on.
const clipProjectShare = .25

// idea is a new idea: a project's brief, a prompt learnt from the account's likes, or exploration,
// on a model drawn from the mix. Exploring takes turns over trying another model, an untried LoRA
// and a new concept alone. A new clip animates a gallery image not yet animated, liked ones first,
// but for its exploring turns, of which half write their own opening scene, and its project and cloud
// turns, which all do; without such an image every clip's opening scene is written.
func (b builder) idea() (wire.Card, error) {
	clips := b.kind == "video"
	// Asking for variety makes Balanced exploratory; Familiar stays as chosen.
	exploration := b.settings.Exploration
	if exploration == "balanced" && b.steering.Explore {
		exploration = "exploratory"
	}
	share, err := exploreShare(b.ctx, b.tx, b.account.ID, exploration)
	if err != nil {
		return wire.Card{}, err
	}
	b.settings.Exploration = exploration
	turns, onProject := b.count, b.count%2 == 0
	if clips {
		turns, onProject = b.kindCount, b.rng.Float64() < clipProjectShare
	}
	exploring := turn(turns, share)
	if !exploring && onProject {
		p, err := projects.EnabledProject(b.ctx, b.tx, b.account.ID, b.models)
		if err != nil {
			return wire.Card{}, err
		}
		if p.ID != 0 {
			return b.projectIdea(p)
		}
	}
	// A turn on a cloud model keeps its model while exploring; Taste leaning to cloud results takes
	// more turns, and leaning away none.
	cloudTurns, cloudLean := cloudShare, b.steering.TraitLean("cloud")
	if cloudLean > 1 {
		cloudTurns = cloudPreferredShare
	}
	onCloud := len(b.cloud) > 0 && cloudLean >= 1 && turn(turns, cloudTurns)
	if clips && !onCloud && (!exploring || b.rng.IntN(2) == 0) {
		b.exploring = exploring
		if !exploring && b.rng.Float64() < chatShare {
			if c, err := b.chatted(); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		if c, err := b.animate(); err != nil || c.Prompt != "" {
			return c, err
		}
	}
	in := wire.Inputs{Model: b.mix.Model(b.models, b.learnt.Scores, b.rng)}
	if onCloud {
		in.Model = b.mix.Model(b.cloud, b.learnt.Scores, b.rng)
	}
	fixedModel := onCloud
	params := map[string]any{}
	// made is a taste idea made as its basis was: on its model, at its size, with its LoRAs.
	var made bool
	loraLean := b.steering.TraitLean("loras")
	var c wire.Card
	var aim, approach, basis string
	var origin int64
	var offered []wire.LoRA
	if len(b.prompts) > 0 && !exploring {
		if basis, err = b.basis(); err != nil {
			return wire.Card{}, err
		}
		c = wire.Card{Source: "taste", Reason: "Learnt from your taste", Prompt: core.TrimPrompt(basis)}
		in.Likes = []string{basis}
		source, err := b.source(basis)
		if err != nil {
			return wire.Card{}, err
		}
		origin = source.ID
		if slices.Contains(b.models, source.Model) && b.rng.IntN(2) == 0 {
			made = true
			in.Model, params, onCloud = source.Model, learn.Carried(source.Params), false
			// A LoRA Taste never wants, no longer installed or shown enough lately is left off, and where
			// that leaves none the writer is offered others in its place.
			stack := learn.StackOf(params["loras"])
			kept := slices.DeleteFunc(slices.Clone(stack), func(l wire.LoRA) bool {
				return !slices.Contains(b.catalogue[in.Model], l.Name) || b.mix.Overused(l.Name)
			})
			if delete(params, "loras"); len(kept) > 0 {
				params["loras"] = kept
			} else if slices.ContainsFunc(stack, func(l wire.LoRA) bool { return b.mix.Overused(l.Name) }) && loraLean >= 1 {
				offered = b.offer(in.Model, slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), b.mix.Overused), nil)
			}
		}
	} else {
		c = wire.Card{Source: "explore"}
		var open []string
		other := b.mix.Explore(b.models, in.Model, exploration, b.rng)
		if other != "" && !fixedModel {
			open = append(open, "model")
		}
		var fresh string
		if !onCloud && loraLean >= 1 {
			fitting := slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), func(name string) bool {
				return b.learnt.LoRAs.Conflict(nil, name, "") != ""
			})
			if fresh = b.mix.Untried(fitting, b.rng); fresh != "" {
				open = append(open, "lora")
			}
		}
		switch append(open, "prompt")[b.mix.Explored%(len(open)+1)] {
		case "model":
			in.Model, c.Reason, aim = other, b.trying(other), "another model, so show what it does well"
			if b.mix.LessLiked(other) {
				approach = lessLikedApproach
				if loraLean >= 1 {
					offered = b.experiment(other, b.catalogue[other], params)
				}
			}
		case "lora":
			params["loras"], c.Reason, aim = []wire.LoRA{b.learnt.Recorded(fresh)}, "Trying the "+b.learnt.LoRAs.Name(fresh)+" LoRA", "the "+fresh+" LoRA"
		default:
			c.Reason, aim = "Exploring a new concept", newConcept
		}
		// The writer replaces this stand-in; without a written idea the card isn't made.
		c.Prompt = "A new idea exploring " + aim + "."
	}
	// What comparisons taught steers ideas only while Dream's taste is on. An experiment on a less liked
	// model has chosen its own LoRAs and guidance.
	if b.steering.On && !onCloud && !made && approach == "" {
		_, exploring := params["loras"]
		b.prefer(in.Model, params)
		// A LoRA drawn so, with a few others for the model, is only offered to the writer, which loads
		// one where it suits the idea it writes; a LoRA being explored is the idea's point.
		if drawn := learn.StackOf(params["loras"]); !exploring && len(drawn) > 0 {
			offered = b.offer(in.Model, b.catalogue[in.Model], drawn)
			delete(params, "loras")
		}
	}
	// Taste leaning away from LoRAs loads none; leaning to them offers some of the model's.
	if !made && loraLean < 1 {
		offered = nil
		delete(params, "loras")
	} else if !made && loraLean > 1 && !onCloud && len(offered) == 0 && params["loras"] == nil && approach == "" {
		offered = b.offer(in.Model, b.catalogue[in.Model], nil)
	}
	if !onCloud && !made {
		b.aspect(in.Model, params)
	}
	if len(params) > 0 {
		in.Params = params
	}
	if onCloud {
		c.Provider = provenance.ProviderCloud
	}
	*b.draft = writer.Writing{Template: c.Prompt, Kind: b.kind, Model: in.Model, LoRAs: learn.Names(learn.StackOf(params["loras"])),
		Aim: aim, Approach: approach, Basis: basis, Origin: origin, Liked: b.liked(c.Source == "explore", basis), Offered: offered, Known: b.learnt.LoRAs,
		Shape: b.shapes[in.Model], Card: b.cards[in.Model], Lean: b.steering, OnCloud: onCloud, Sized: made}
	return wire.WithInputs(c, in), nil
}

func (b builder) projectIdea(p wire.Project) (wire.Card, error) {
	// The card's prompt opens with the description itself, unlabelled.
	prompt := strings.TrimPrefix(strings.Join(p.Brief.Lines(), "\n"), "Brief: ")
	models := b.models
	if len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
	}
	in := wire.Inputs{Project: p.Name, Styles: p.Brief.Styles}
	recipes, err := b.recipes(p, models)
	if err != nil {
		return wire.Card{}, err
	}
	if len(recipes) > 0 {
		r := recipes[b.rng.IntN(len(recipes))]
		in.Model, in.Params = r.Model, recipeParams(r, b.provider)
	} else if len(models) > 0 {
		in.Model = b.mix.Model(models, b.learnt.Scores, b.rng)
	}
	// What they liked in the project's chats leads the liked prompts its writer sees.
	liked, err := projects.ChatLikes(b.ctx, b.tx, b.account.ID, p.ID)
	if err != nil {
		return wire.Card{}, err
	}
	draft := writer.Writing{Kind: b.kind, Model: in.Model, LoRAs: learn.Names(learn.StackOf(in.Params["loras"])), Known: b.learnt.LoRAs, Liked: append(liked, b.liked(false, "")...), Project: &p,
		Shape: b.shapes[in.Model], Card: b.cards[in.Model], Lean: b.steering, Sized: in.Params["size"] != nil}
	c := wire.Card{Source: "project", ProjectID: &p.ID, Reason: "Following the project brief for " + p.Name, Prompt: core.TrimPrompt(prompt)}
	draft.Template = c.Prompt
	*b.draft = draft
	return wire.WithInputs(c, in), nil
}

// recipes are the project's recipes that make this kind now: on one of its models, with every LoRA
// there to load. Without one the project's ideas run as they would without recipes.
func (b builder) recipes(p wire.Project, models []string) ([]settings.Recipe, error) {
	if len(p.Constraints.Recipes) == 0 {
		return nil, nil
	}
	saved, err := settings.ReadRecipes(b.ctx, b.tx, b.account.ID)
	return slices.DeleteFunc(saved, func(r settings.Recipe) bool {
		return r.Kind != b.kind || !slices.Contains(models, r.Model) ||
			!slices.ContainsFunc(p.Constraints.Recipes, func(name string) bool { return strings.EqualFold(name, r.Name) }) ||
			slices.ContainsFunc(r.Settings.LoRAs, func(l provenance.LoRA) bool { return !slices.Contains(b.listed[r.Model], l.Name) })
	}), err
}

// recipeParams are a recipe's settings as a card's request fields.
func recipeParams(r settings.Recipe, provider provenance.Provider) map[string]any {
	params := map[string]any{}
	raw, _ := json.Marshal(r.Settings.Fields(r.Kind, provider))
	_ = json.Unmarshal(raw, &params)
	if len(r.Settings.LoRAs) > 0 {
		loras := make([]wire.LoRA, len(r.Settings.LoRAs))
		for i, l := range r.Settings.LoRAs {
			loras[i] = wire.LoRA{Name: l.Name, Weight: l.Strength}
		}
		params["loras"] = loras
	}
	return params
}

// How many liked prompts a new idea's writer sees, fewest and most; a new concept sees fewer, so
// familiar motifs don't lead it.
var (
	likedPrompts        = [2]int{3, 4}
	exploreLikedPrompts = [2]int{1, 3}
)

// chatShare is how often a clip that would animate a gallery image takes one from a recent chat first.
// Of those, bridgeShare first look for two to join.
const (
	chatShare   = 1. / 3
	bridgeShare = .5
)

// recentChats and recentChat bound the chats a clip continues: how many of the latest, and how lately
// each was updated.
const (
	recentChats = 12
	recentChat  = 14 * 24 * time.Hour
)
