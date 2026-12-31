package loras

import (
	"cmp"
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// listedLoRA is a LoRA as the assistant chooses from it: its name, the one people see where that says more, and
// the start of its description; info reads the rest.
type listedLoRA struct {
	Name          string    `json:"name"`
	Title         string    `json:"title,omitempty"`
	Description   string    `json:"description,omitempty"`
	Strength      float64   `json:"strength,omitempty"`
	StrengthRange []float64 `json:"strengthRange,omitempty"`
	// EditOnly is a LoRA only edits and outpainting take.
	EditOnly bool `json:"editOnly,omitempty"`
	// Models are those of its family's asked for that take it, where not all of them do.
	Models []string `json:"models,omitempty"`
}

// familyLoRAs are the LoRAs of the models asked for that share a family, or of one without a family.
type familyLoRAs struct {
	Family string       `json:"family,omitempty"`
	Models []string     `json:"models"`
	LoRAs  []listedLoRA `json:"loras"`
}

type skippedModel struct {
	Model  string `json:"model"`
	Reason string `json:"reason"`
}

type loraFamilies struct {
	Families []familyLoRAs  `json:"families"`
	Skipped  []skippedModel `json:"skipped,omitempty"`
}

// Tools are the LoRAs' tools.
func (s *Service) Tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"loras": {Title: "LoRAs", Call: s.tool, InputSchema: plugin.Schema(core.ReadAction(`"list","info"`, "list the LoRAs of one or more models, or read one LoRA in full.")+`,
"model":{"type":"string","description":"list and info: the generation model."},
"models":{"type":"array","items":{"type":"string"},"description":"list: several generation models at once, in place of model. Returns families, each with its models and its LoRAs once (a LoRA only some of them take names those in models), and skipped, the models without LoRAs."},
"name":{"type":"string","description":"info: the LoRA."}`, `"action"`),
			Description: "List the LoRAs models can use, or read one. For several models, pass them all as models in one list call, never one call each. Call it before generate, never beside it, as generate takes the names it gives; title is the name people see, where it differs."},
	}
}

func (s *Service) tool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string   `json:"action"`
		Model  string   `json:"model"`
		Models []string `json:"models"`
		Name   string   `json:"name"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !a.Access.Features["loras"] {
		return nil, accounts.FeatureError("loras")
	}
	switch args.Action {
	case "list":
		if len(args.Models) > 0 {
			return s.loraFamilies(ctx, a, append(args.Models, args.Model))
		}
	case "info":
	default:
		return nil, plugin.Choose([]string{"list", "info"})
	}
	if err := s.canUseLoras(ctx, a, args.Model); err != nil {
		return nil, err
	}
	takers, err := s.loraTakers(ctx, a)
	if err != nil {
		return nil, err
	}
	switch why := takers.refuses(args.Model); {
	case why == noLoRAs && args.Action == "list":
		return []listedLoRA{}, nil
	case why != "":
		return nil, plugin.ToolError{Message: args.Model + " " + why}
	case args.Action == "info":
		return s.Info(ctx, a, loraQuery{ID: args.Name, Model: args.Model})
	}
	chooser, err := s.loraChooser(ctx)
	if err != nil {
		return nil, err
	}
	return chooser.list(ctx, a, args.Model)
}

// loraFamilies lists several models' LoRAs, each family's once.
func (s *Service) loraFamilies(ctx context.Context, a accounts.Account, models []string) (loraFamilies, error) {
	out := loraFamilies{Families: []familyLoRAs{}}
	takers, err := s.loraTakers(ctx, a)
	if err != nil {
		return out, err
	}
	chooser, err := s.loraChooser(ctx)
	if err != nil {
		return out, err
	}
	asked := map[string]bool{"": true}
	// at is where each family, or model without one, is in out.
	at := map[string]int{}
	for _, model := range models {
		if asked[model] {
			continue
		}
		asked[model] = true
		why := takers.refuses(model)
		if err := s.canUseLoras(ctx, a, model); err != nil {
			why = plugin.ToolRefusal(err)
		}
		var loras []listedLoRA
		if why == "" {
			if loras, err = chooser.list(ctx, a, model); ctx.Err() != nil {
				return out, context.Cause(ctx)
			} else if err != nil {
				why = "can't list its LoRAs right now"
			}
		}
		if why != "" {
			out.Skipped = append(out.Skipped, skippedModel{model, why})
			continue
		}
		family := radiance.FamilyOf(takers.models, model)
		key := cmp.Or(family, "\x00"+model)
		i, seen := at[key]
		if !seen {
			i = len(out.Families)
			at[key] = i
			out.Families = append(out.Families, familyLoRAs{Family: family, LoRAs: []listedLoRA{}})
		}
		group := &out.Families[i]
		group.Models = append(group.Models, model)
		// Models of a family may take different bases, and Radiance may refuse one a LoRA others take.
		for _, lora := range loras {
			n := slices.IndexFunc(group.LoRAs, func(other listedLoRA) bool { return other.Name == lora.Name })
			if n < 0 {
				n = len(group.LoRAs)
				group.LoRAs = append(group.LoRAs, lora)
			}
			group.LoRAs[n].Models = append(group.LoRAs[n].Models, model)
		}
	}
	for _, group := range out.Families {
		for i := range group.LoRAs {
			if len(group.LoRAs[i].Models) == len(group.Models) {
				group.LoRAs[i].Models = nil
			}
		}
	}
	return out, nil
}

// noLoRAs is why loraTakers refuses a model that takes none.
const noLoRAs = "does not support LoRAs"

// loraTakers says which models take LoRAs, so Radiance, whose refusal lists every model it serves,
// is never asked about one that doesn't.
type loraTakers struct {
	models []radiance.Model
	cards  map[string]capability.Set
	cloud  func(model string) bool
}

func (s *Service) loraTakers(ctx context.Context, a accounts.Account) (loraTakers, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return loraTakers{}, plugin.UpstreamError(err)
	}
	cards, err := modelrecords.Capabilities(ctx, s.Store, models)
	return loraTakers{models, cards, func(model string) bool {
		return modelnames.IsCloud(model) || slices.ContainsFunc(provenance.Kinds, func(kind string) bool {
			return s.Queue.ProviderOf(kind, model) == provenance.ProviderCloud
		})
	}}, err
}

// refuses is why a model has no LoRAs to list, or "".
func (t loraTakers) refuses(model string) string {
	card, listed := t.cards[model]
	switch {
	case t.cloud(model):
		return noLoRAs
	case !listed:
		return "is not a model Studio lists; use an id from the models tool"
	case card.LoRAs:
		return ""
	case card.Kind == "unknown":
		// A model Radiance hasn't opened yet has no kind, but its card may name the bases it takes.
		if m := radiance.ModelNamed(t.models, model); len(m.Metadata.LoRABaseModels) > 0 && !m.NoLoRAs() {
			return ""
		}
	}
	return noLoRAs
}

// loraChooser lists models' LoRAs for the assistant, without those no administrator has reviewed.
type loraChooser struct {
	*Service
	known      LoRAs
	unreviewed map[string]bool
}

func (s *Service) loraChooser(ctx context.Context) (loraChooser, error) {
	known, err := Load(ctx, s.Store)
	if err != nil {
		return loraChooser{}, err
	}
	unreviewed, err := s.Store.Models.Unreviewed(ctx, "loras")
	return loraChooser{s, known, unreviewed}, err
}

func (c loraChooser) list(ctx context.Context, a accounts.Account, model string) ([]listedLoRA, error) {
	list, err := c.List(ctx, a, modelQuery{model})
	if err != nil {
		return nil, err
	}
	out := make([]listedLoRA, 0, len(list.Data))
	for _, d := range list.Data {
		var id string
		var metadata struct{ Studio struct{ Description string } }
		_, _ = json.Unmarshal(d["id"], &id), json.Unmarshal(d["metadata"], &metadata)
		if c.unreviewed[id] {
			continue
		}
		rec := c.known.Of(id)
		out = append(out, listedLoRA{
			Name:          id,
			Title:         c.title(id),
			Description:   briefly(metadata.Studio.Description),
			Strength:      rec.Strength,
			StrengthRange: rec.StrengthRange,
			EditOnly:      rec.Role == RoleEdit,
		})
	}
	return out, nil
}

// title is the name people see a LoRA by, or "" where it says no more than its ID.
func (c loraChooser) title(id string) string {
	title := c.known.Name(id)
	if title == modelnames.FromID(id) || modelnames.Squash(title) == modelnames.Squash(id) {
		return ""
	}
	return title
}

// mostBrief is how many characters of a LoRA's description a list gives.
const mostBrief = 160

var (
	// sentence is a line's next sentence, a full stop within a version or name ending none.
	sentence = regexp.MustCompile(`[^\n]+?(?:[.!?]+(?:\s+|$)|\n|$)`)
	// licensing is a sentence about a LoRA's licence rather than what it does.
	licensing = regexp.MustCompile(`(?i)\blicen[cs]ed (?:under|by|to|for)\b|\blicen[cs]e(?: agreement)?\s*(?:[:.]|$)|\b(?:under|subject to|accept|agree to|read) (?:the|this|its|an?)\b.{0,60}\blicen[cs]e|©|\bcopyright\b|\ball rights reserved\b|\bnon-?commercial\b|\bcommercial use\b`)
)

// briefly is the start of a description, past any opening about its licence.
func briefly(description string) string {
	rest := strings.TrimSpace(description)
	for rest != "" {
		first := sentence.FindString(rest)
		if first == "" || !licensing.MatchString(strings.TrimSpace(first)) {
			break
		}
		rest = strings.TrimSpace(strings.TrimPrefix(rest, first))
	}
	short := []rune(strings.Join(strings.Fields(cmp.Or(rest, description)), " "))
	if len(short) > mostBrief {
		return strings.TrimSpace(string(short[:mostBrief])) + "…"
	}
	return string(short)
}
