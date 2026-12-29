package generation

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// The rules an Invalid names, which a log carries without the refusal's text.
const (
	ruleTaste    = "taste"
	ruleStrength = "lora strength"
)

type typedKey struct{}

// WithTyped marks a call under ctx as the person's own run of it, whose prompts Taste's Always and
// Never words don't cover.
func WithTyped(ctx context.Context) context.Context {
	return context.WithValue(ctx, typedKey{}, true)
}

// Typed reports whether a person gave a call its prompts, in Studio's own screens or by running a
// chat's call themselves, rather than an assistant.
func Typed(ctx context.Context) bool {
	return ctx.Value(typedKey{}) != nil || queue.From(ctx).Kind == ""
}

// wanted refuses prompts naming what the account's Taste never includes, and whole prompts (not a
// part added or swapped in) lacking what it always includes, so a chat rewrites them.
func (s Service) wanted(ctx context.Context, a store.Account, whole bool, prompts ...string) error {
	if s.Taste == nil || s.Taste.Broken == nil || Typed(ctx) {
		return nil
	}
	// One refusal names every word broken in every prompt, with prompt numbers for batches so one
	// targeted rewrite fixes them all.
	var nevers, missings []string
	var neverAt, missingAt []string
	for i, prompt := range prompts {
		never, missing, err := s.Taste.Broken(ctx, a.ID, prompt)
		if err != nil {
			return err
		}
		nevers = append(nevers, never...)
		if len(prompts) > 1 {
			if q := quoted(never); len(q) > 0 {
				neverAt = append(neverAt, fmt.Sprintf("prompt %d: %s", i+1, strings.Join(q, ", ")))
			}
		}
		if whole {
			missings = append(missings, missing...)
			if len(prompts) > 1 {
				if q := quoted(missing); len(q) > 0 {
					missingAt = append(missingAt, fmt.Sprintf("prompt %d: %s", i+1, strings.Join(q, ", ")))
				}
			}
		}
	}
	var problems []string
	if nevers = quoted(nevers); len(nevers) > 0 {
		where := ""
		if len(neverAt) > 0 {
			where = " (" + strings.Join(neverAt, "; ") + ")"
		}
		problems = append(problems, "the user's taste never includes "+strings.Join(nevers, ", ")+where+"; rewrite the prompts without them")
	}
	if missings = quoted(missings); len(missings) > 0 {
		where := ""
		if len(missingAt) > 0 {
			where = " (" + strings.Join(missingAt, "; ") + ")"
		}
		problems = append(problems, "the user's taste always includes "+strings.Join(missings, ", ")+where+"; rewrite the prompts with them")
	}
	if len(problems) > 0 {
		return Invalid{Rule: ruleTaste, Reason: strings.Join(problems, "; ")}
	}
	return nil
}

func (s Service) wantedReuse(ctx context.Context, a store.Account, ids []int64, kind, model string, overrides store.Settings) error {
	if s.Taste == nil || s.Taste.Steering == nil {
		return nil
	}
	if len(ids) == 0 {
		if model != "" || len(overrides.LoRAs) > 0 || overrides.Size != "" {
			return s.WantedSettings(ctx, a, model, overrides, queue.Capabilities{})
		}
		return nil
	}
	var cards map[string]queue.Capabilities
	cardOf := func(m string) queue.Capabilities {
		if cards == nil {
			cards = map[string]queue.Capabilities{}
			if entries, err := s.catalogue(ctx, a, ""); err == nil {
				for _, e := range entries {
					cards[e.ID] = e.Capabilities
				}
			}
		}
		return cards[m]
	}
	for _, id := range ids {
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			return err
		}
		effKind, effModel := cmp.Or(kind, item.Kind), cmp.Or(model, item.Model)
		eff := overrides
		if effKind == item.Kind && effModel == item.Model {
			eff = item.Settings
			eff.LoRAs = slices.Clone(item.Settings.LoRAs)
			if eff.Size == "" && item.Width > 0 && item.Height > 0 {
				eff.Size = fmt.Sprintf("%dx%d", item.Width, item.Height)
			}
			if changes, err := json.Marshal(overrides); err == nil {
				_ = json.Unmarshal(changes, &eff)
			}
		}
		if err := s.WantedSettings(ctx, a, effModel, eff, cardOf(effModel)); err != nil {
			return err
		}
	}
	return nil
}

// never is what the account's Taste marks never, with the facts that say what it covers.
func (s Service) never(ctx context.Context, a store.Account) (never taste.Side, facts taste.Facts, err error) {
	if s.Taste == nil || s.Taste.Steering == nil {
		return never, facts, nil
	}
	steering, err := s.Taste.Steering(ctx, a.ID, "")
	if err != nil {
		return never, facts, err
	}
	if len(steering.Never.Refs) > 0 && s.Taste.Facts != nil {
		facts, err = s.Taste.Facts(ctx)
	}
	return steering.Never, facts, err
}

// neverModel reports whether WantedSettings refuses a model whatever settings it runs with: itself,
// its family or one of its traits is marked never. Whether a run has LoRAs is no trait of the model.
func neverModel(never taste.Side, facts taste.Facts, model string) bool {
	if taste.HasFold(never.IDs("models"), model) {
		return true
	}
	if family := facts.Family(model); family != "" && taste.HasFold(never.IDs("families"), family) {
		return true
	}
	return slices.ContainsFunc(facts.ResultTraits(model, nil), func(trait string) bool {
		return trait != "no-loras" && taste.HasFold(never.IDs("traits"), trait)
	})
}

// WantedSettings refuses a model, family, LoRA, LoRA role, shape, resolution or broad trait the
// account's Taste marks never, so Chat and MCP enforce every Never rule Dream enforces.
func (s Service) WantedSettings(ctx context.Context, a store.Account, model string, settings store.Settings, card queue.Capabilities) error {
	never, facts, err := s.never(ctx, a)
	if err != nil || len(never.Refs) == 0 {
		return err
	}
	var problems []string
	add := func(label, value string) {
		if value == "" {
			return
		}
		entry := label + " " + strconv.Quote(value)
		if !slices.Contains(problems, entry) {
			problems = append(problems, entry)
		}
	}
	if model != "" {
		if taste.HasFold(never.IDs("models"), model) {
			add("model", model)
		}
		if fam := facts.Family(model); fam != "" && taste.HasFold(never.IDs("families"), fam) {
			add("model family", fam)
		}
	}
	loraNames := make([]string, 0, len(settings.LoRAs))
	for _, l := range settings.LoRAs {
		loraNames = append(loraNames, l.Name)
		if taste.HasFold(never.IDs("loras"), l.Name) {
			add("LoRA", l.Name)
		}
	}
	for _, role := range facts.Roles(loraNames) {
		if role != "" && taste.HasFold(never.IDs("roles"), role) {
			add("LoRA role", role)
		}
	}
	size := cmp.Or(settings.Size, card.DefaultSize)
	if w, h, ok := parseSize(size); ok {
		if shape := taste.Orientation(float64(w), float64(h)); shape != "" && taste.HasFold(never.IDs("shapes"), shape) {
			add("shape", shape)
		}
		if res := taste.Resolution(float64(w), float64(h)); res != "" && taste.HasFold(never.IDs("resolutions"), res) {
			add("resolution", cmp.Or(taste.ResolutionName(res), res))
		}
	}
	if model != "" {
		for _, trait := range facts.ResultTraits(model, loraNames) {
			if taste.HasFold(never.IDs("traits"), trait) {
				add("trait", trait)
			}
		}
	}
	if len(problems) > 0 {
		return Invalid{Rule: ruleTaste, Reason: "the user's taste never uses " + strings.Join(problems, ", ") + "; choose another option"}
	}
	return nil
}

func parseSize(size string) (int, int, bool) {
	ws, hs, ok := strings.Cut(strings.ToLower(strings.TrimSpace(size)), "x")
	if !ok {
		return 0, 0, false
	}
	w, errW := strconv.Atoi(ws)
	h, errH := strconv.Atoi(hs)
	return w, h, errW == nil && errH == nil && w > 0 && h > 0
}

// quoted is each distinct word once, quoted, in the order they came.
func quoted(words []string) []string {
	var out []string
	for _, word := range words {
		if q := strconv.Quote(word); !slices.Contains(out, q) {
			out = append(out, q)
		}
	}
	return out
}
