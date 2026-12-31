package generation

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library/recipes"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// ReuseSettings are the settings reuse changes, their LoRAs named as generate's are.
type ReuseSettings struct {
	provenance.Settings
	LoRAs []AskedLoRA `json:"loras"`
}

// ReuseRequest is what running gallery items again asks for, by the names reuse gives each argument.
type ReuseRequest struct {
	IDs         []int64       `json:"ids"`
	Mode        string        `json:"mode"`
	Prompt      *string       `json:"prompt"`
	Model       string        `json:"model"`
	Recipe      string        `json:"recipe"`
	Closest     bool          `json:"recipe_closest"`
	RecipeLoRAs bool          `json:"recipe_loras_only"`
	Kind        string        `json:"kind"`
	Count       int           `json:"count"`
	Settings    ReuseSettings `json:"settings"`
	Enhance     string        `json:"enhance"`
	AddOns      *[]string     `json:"enhance_add_ons"`
	Set         int64         `json:"set"`
	Only        string        `json:"only"`
	Add         string        `json:"add"`
	Swap        *struct {
		From string `json:"from"`
		To   string `json:"to"`
	} `json:"swap"`
	SetAside []string `json:"set_aside"`
}

// Reuse runs gallery items, or a set's, again with the changes asked, and names the items it skipped.
func (s Service) Reuse(ctx context.Context, a accounts.Account, args ReuseRequest) (*Report, []int64, error) {
	var err error
	if args.Model, err = s.Model(ctx, a, args.Kind, args.Model); err != nil {
		return nil, nil, err
	}
	if err := s.inSet(ctx, a, &args); err != nil {
		return nil, nil, err
	}
	if !items.ValidSelection(args.IDs) || len(args.IDs) > jobrequest.MaxReuse {
		return nil, nil, invalid(fmt.Sprintf("give 1 to %d distinct gallery item IDs", jobrequest.MaxReuse))
	}
	if args.SetAside, err = s.aside(ctx, a, args.SetAside); err != nil {
		return nil, nil, err
	}
	ctx = settingAside(ctx, args.SetAside)
	parts := []string{args.Add}
	if args.Swap != nil {
		parts = append(parts, args.Swap.To)
	}
	if err := s.wanted(ctx, a, false, parts...); err != nil {
		return nil, nil, err
	}
	if args.Prompt != nil {
		if err := s.wanted(ctx, a, true, *args.Prompt); err != nil {
			return nil, nil, err
		}
	}
	named, err := s.NamedLoRAs(ctx, a, args.Model, args.Settings.LoRAs)
	if err != nil {
		return nil, nil, err
	}
	if named != nil {
		args.Settings.Settings.LoRAs = *named
	}
	whole := false
	if args.Recipe != "" {
		recipe, err := recipes.Named(ctx, s.Services, a, args.Recipe, args.Closest, args.RecipeLoRAs)
		if err != nil {
			return nil, nil, err
		}
		whole = recipe.Model != ""
		if !whole && named == nil {
			named = &recipe.Settings.LoRAs
			args.Settings.Settings.LoRAs = *named
			if args.Model != "" {
				if err := s.fitLoRAs(ctx, args.Model, *named); err != nil {
					return nil, nil, err
				}
			}
		}
		if whole {
			if args.Model != "" || args.Kind != "" {
				return nil, nil, invalid("a recipe names its own model and kind; leave them out")
			}
			args.Kind, args.Model = recipe.Kind, recipe.Model
			if args.Settings.Settings, err = overRecipe(recipe.Settings, args.Settings.Settings, false); err != nil {
				return nil, nil, err
			}
		}
	}
	if err := s.wantedReuse(ctx, a, args.IDs, args.Kind, args.Model, args.Settings.Settings); err != nil {
		return nil, nil, err
	}
	r := jobrequest.Reuse{Recipe: whole, LoRAs: named, Prompt: args.Prompt, Model: args.Model, Kind: args.Kind, Count: args.Count, Settings: args.Settings.Settings, Enhance: args.Enhance, EnhanceAddOns: args.AddOns, SetAside: args.SetAside}
	if r.Change, err = s.change(ctx, a, args); err != nil {
		return nil, nil, err
	}
	if args.Prompt == nil && args.Kind != "audio" && a.Access.Features["promptAssistant"] && (args.AddOns == nil || slices.Contains(*args.AddOns, settings.AddOnGuides)) {
		r.Moved = func(item items.Media) (string, error) {
			return s.movedLevel(asking(ctx, args.AddOns), a, item, args.Model)
		}
	}
	switch args.Mode {
	case "", "again":
	case "same_seed":
		r.SameSeed = true
	case "reference":
		r.Reference = true
	default:
		return nil, nil, invalid("choose again, same_seed or reference")
	}
	jobs, skipped, err := s.Queue.Recreate(ctx, a, args.IDs, r)
	if err != nil {
		return nil, nil, err
	}
	out, err := s.report(ctx, a, jobs)
	return out, skipped, err
}

// movedLevel is the Enhance level of an item's prompt run on another model than it was written for: adapted
// to that model's guide where it has one of its own, unless the words are a person's.
func (s Service) movedLevel(ctx context.Context, a accounts.Account, item items.Media, to string) (string, error) {
	made, err := s.Store.Items.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil || !made.Before().Written().Theirs(item.Prompt) {
		return "", err
	}
	entries, err := s.entries(ctx, a, "")
	if err != nil {
		// A cloud model's guide is found by its name.
		slog.Warn("Look up the guides of a reused prompt's models", "from", item.Model, "to", to, "error", err)
	}
	was, err := s.guidesOf(ctx, a, entries, item.Model)
	if err != nil {
		return "", err
	}
	now, err := s.guidesOf(ctx, a, entries, to)
	if err != nil || len(now) == 0 || slices.Equal(was, now) {
		return "", err
	}
	return settings.EnhanceGuides, nil
}

// inSet names the items of the set a request gives in place of IDs, one result each.
func (s Service) inSet(ctx context.Context, a accounts.Account, args *ReuseRequest) error {
	if args.Set == 0 {
		return nil
	}
	if len(args.IDs) > 0 || args.Only != "" && args.Only != "disliked" {
		return invalid("give ids or a set, and only disliked or nothing")
	}
	filter := listing.GalleryFilter{Set: args.Set}
	if args.Only == "disliked" {
		filter.Verdict = "hide"
	}
	items, err := s.Store.Listing.Gallery(ctx, a.ID, filter, nil, jobrequest.MaxReuse+1)
	if err != nil {
		return err
	}
	if len(items) == 0 || len(items) > jobrequest.MaxReuse {
		return invalid(fmt.Sprintf("that set has %d such items; reuse runs 1 to %d, so name ids instead", len(items), jobrequest.MaxReuse))
	}
	for _, item := range items {
		args.IDs = append(args.IDs, item.ID)
	}
	args.Count = cmp.Or(args.Count, 1)
	return nil
}

// change is how a request rewrites each item's prompt, by its swap then its addition; nil for neither.
func (s Service) change(ctx context.Context, a accounts.Account, args ReuseRequest) (func(string) string, error) {
	var change func(string) string
	if args.Swap != nil {
		if args.Swap.From == "" {
			return nil, invalid("give swap a from")
		}
		from, found := regexp.MustCompile("(?i)"+regexp.QuoteMeta(args.Swap.From)), false
		for _, id := range args.IDs {
			item, err := s.Store.Items.Media(ctx, a.ID, id)
			if err != nil {
				return nil, err
			}
			if args.Prompt != nil {
				item.Prompt = *args.Prompt
			}
			found = found || from.MatchString(item.Prompt)
		}
		if !found {
			return nil, invalid("no prompt has " + strconv.Quote(args.Swap.From))
		}
		change = func(prompt string) string { return from.ReplaceAllLiteralString(prompt, args.Swap.To) }
	}
	if add := strings.TrimSpace(args.Add); add != "" {
		swap := change
		change = func(prompt string) string {
			if swap != nil {
				prompt = swap(prompt)
			}
			return strings.TrimRight(prompt, " ,.;\n") + ", " + add
		}
	}
	return change, nil
}

// UpscaleRequest is a gallery item to make larger, twice where no scale is given.
type UpscaleRequest struct {
	ID       int64    `json:"id"`
	Scale    int      `json:"scale"`
	Strength *float64 `json:"strength"`
}

// Upscale queues an upscale of a gallery image or video with the account's upscaler.
func (s Service) Upscale(ctx context.Context, a accounts.Account, args UpscaleRequest) (*Report, error) {
	source, err := s.Store.Items.Media(ctx, a.ID, args.ID)
	if err != nil {
		return nil, invalid("choose an image or video in the gallery")
	}
	options, err := s.Queue.UpscaleOptions(ctx, a)
	if err != nil {
		return nil, err
	}
	engine, ok := options.Engine(source.Kind == "video", cmp.Or(args.Scale, 2))
	if !ok {
		return nil, invalid("no upscaler is available for this item")
	}
	job := jobs.JobInput{Settings: provenance.Settings{Strength: options.StrengthOn(engine, args.Strength)}, Scale: args.Scale}.Job("upscale", "")
	job.Model, job.ParentID = engine.ID, &args.ID
	job, err = s.Queue.Admit(ctx, a, job)
	if err != nil {
		return nil, err
	}
	return s.report(ctx, a, []jobs.Job{job})
}
