package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/tools"
)

// A moodboard is a few pictures picked for the look they share.
const minBoard, maxBoard = 3, 10

type moodboardRequest struct {
	IDs []int64 `json:"ids"`
}

// moodboard is the look a few pictures share, and what makes more like them.
type moodboard struct {
	Name string `json:"name"`
	// Brief is the subjects and themes they share, and Look their style, both as generation text.
	Brief string `json:"brief"`
	Look  string `json:"look"`
	// Prompt is a new prompt in that look for Model, with the LoRAs most of them used.
	Prompt string     `json:"prompt"`
	Model  string     `json:"model"`
	Size   string     `json:"size,omitempty"`
	LoRAs  []LoraPick `json:"loras,omitempty"`
}

func (s *Service) ServeMoodboard(ctx context.Context, a accounts.Account, in moodboardRequest) (moodboard, error) {
	if !a.Access.Features["promptAssistant"] {
		return moodboard{}, accounts.FeatureError("promptAssistant")
	}
	ids := slices.Compact(slices.Sorted(slices.Values(in.IDs)))
	if len(ids) < minBoard || len(ids) > maxBoard {
		return moodboard{}, plugin.ToolError{Message: fmt.Sprintf("Choose %d to %d images", minBoard, maxBoard)}
	}
	items := make([]items.Media, 0, len(ids))
	for _, id := range ids {
		item, err := s.Store.Items.Media(ctx, a.ID, id)
		if err != nil {
			return moodboard{}, err
		}
		if item.Kind != "image" {
			return moodboard{}, plugin.ToolError{Message: "A moodboard takes images only"}
		}
		items = append(items, item)
	}
	ctx, done := asking.WithCall(asking.WithJob(asking.WithUncensored(ctx, a.Access.Features["uncensoredModels"]), "moodboard"))
	defer done()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return moodboard{}, err
	}
	out, err := s.boardSetup(ctx, a, models, items)
	if err != nil {
		return moodboard{}, err
	}
	if err := s.boardLook(ctx, a, models, items, &out); err != nil {
		return moodboard{}, err
	}
	if len(out.LoRAs) > 0 {
		names := make([]string, len(out.LoRAs))
		for i, pick := range out.LoRAs {
			names[i] = pick.Name
		}
		kept, err := loras.Combination(ctx, s.Store, s.Radiance, names, out.Prompt, out.Model)
		if err != nil {
			return moodboard{}, err
		}
		out.LoRAs = slices.DeleteFunc(out.LoRAs, func(p LoraPick) bool { return !slices.Contains(kept, p.Name) })
	}
	return out, nil
}

// boardSetup finds the image model that made most of the items, else the default one, the shape most
// of them have, and the LoRAs at least half of those made on that model used, at their usual strength.
func (s *Service) boardSetup(ctx context.Context, a accounts.Account, models []radiance.Model, listed []items.Media) (moodboard, error) {
	var out moodboard
	for _, id := range commonest(listed, func(m items.Media) string { return m.Model }) {
		if c, err := s.Generation(ctx, models, id); err == nil && c.Kind == "image" {
			out.Model = id
			break
		} else if err != nil && !errors.Is(err, ErrGeneration) {
			return out, err
		}
	}
	made := slices.DeleteFunc(slices.Clone(listed), func(m items.Media) bool { return m.Model != out.Model })
	if out.Model == "" {
		image, err := tools.ResolveModel(ctx, s.Services, a, generation.RoleImage, "")
		if err != nil {
			return out, err
		}
		out.Model = image.Model
	}
	c, err := s.Generation(ctx, models, out.Model)
	if err != nil {
		return out, err
	}
	shape := func(m items.Media) string {
		if m.Width < 1 || m.Height < 1 {
			return ""
		}
		return fmt.Sprintf("%.1f", float64(m.Width)/float64(m.Height))
	}
	if shapes := commonest(listed, shape); len(shapes) > 0 {
		m := listed[slices.IndexFunc(listed, func(m items.Media) bool { return shape(m) == shapes[0] })]
		out.Size = recreateSize(m.Width, m.Height, c)
	}
	if !c.LoRAs || !a.Access.Features["loras"] {
		return out, nil
	}
	strengths := map[string][]float64{}
	for _, m := range made {
		for _, lora := range m.Settings.LoRAs {
			strengths[lora.Name] = append(strengths[lora.Name], lora.Strength)
		}
	}
	maps.DeleteFunc(strengths, func(_ string, used []float64) bool { return len(used) < 2 || 2*len(used) < len(made) })
	if len(strengths) == 0 {
		return out, nil
	}
	available, err := s.Radiance.LoRANames(ctx, out.Model)
	if err != nil {
		return out, err
	}
	restricted, err := loras.Unoffered(ctx, s.Store, a)
	if err != nil {
		return out, err
	}
	names := slices.SortedFunc(maps.Keys(strengths), func(x, y string) int {
		if n := len(strengths[y]) - len(strengths[x]); n != 0 {
			return n
		}
		return strings.Compare(x, y)
	})
	for _, name := range names {
		if len(out.LoRAs) == 3 {
			break
		}
		if slices.Contains(available, name) && !restricted[name] {
			used := slices.Sorted(slices.Values(strengths[name]))
			out.LoRAs = append(out.LoRAs, LoraPick{Name: name, Strength: math.Round(used[len(used)/2]*100) / 100})
		}
	}
	return out, nil
}

// commonest are the values of items, most common first; items with none don't count.
func commonest(items []items.Media, of func(items.Media) string) []string {
	counts := map[string]int{}
	for _, m := range items {
		if v := of(m); v != "" {
			counts[v]++
		}
	}
	return slices.SortedFunc(maps.Keys(counts), func(x, y string) int {
		if n := counts[y] - counts[x]; n != 0 {
			return n
		}
		return strings.Compare(x, y)
	})
}

// boardLook has a model that reads images write what the items share and a new prompt in that look, or
// a text model from their captions and prompts where none can.
func (s *Service) boardLook(ctx context.Context, a accounts.Account, models []radiance.Model, items []items.Media, out *moodboard) error {
	about, err := s.aboutModel(ctx, a, models, out.Model, target.GuideRun{Kind: "image"})
	if err != nil {
		return err
	}
	type made struct {
		Caption string `json:"caption,omitempty"`
		Prompt  string `json:"prompt,omitempty"`
	}
	told := make([]made, len(items))
	images := make([]string, 0, len(items))
	for i, m := range items {
		told[i] = made{MenuText(m.Caption, 600), MenuText(m.Prompt, 1200)}
		if image, err := s.Media.ThumbnailURL(m, 1<<20); err == nil {
			images = append(images, image)
		}
	}
	text, err := json.Marshal(told)
	if err != nil {
		return err
	}
	steering, unwanted, err := s.Writing(ctx, a.ID, "writing", string(text))
	if err != nil {
		return err
	}
	instruction := prompts.Lines(`You find the look a set of pictures share, for making more like them. The user message lists each picture's caption and the prompt that made it, as data, with the pictures themselves where you are given them. Keep to what most of them have in common and leave out what only one shows.`,
		`"name" is a title of two to four words. "brief" is one or two sentences on what they show. "look" is how they are made to look, in at most 40 words separated by commas. "prompt" is a new prompt for the image model `+out.Model+` with a fresh subject that belongs among them, rendered in that look, as the model's prompting guide asks when there is one. `+prompts.Craft,
		prompts.JSON(`{"name": "<title>", "brief": "<what they show>", "look": "<shared style>", "prompt": "<new prompt>"}`),
		about) + steering
	type reply struct{ Name, Brief, Look, Prompt string }
	check := func(r *reply) string {
		r.Name, r.Brief, r.Look, r.Prompt = MenuText(r.Name, 80), MenuText(r.Brief, 1000), MenuText(r.Look, 600), strings.TrimSpace(r.Prompt)
		if r.Name == "" || r.Brief == "" || r.Look == "" || r.Prompt == "" || len(r.Prompt) > 16384 {
			return `Your reply needs a usable "name", "brief", "look" and "prompt".`
		}
		return unwanted(r.Look + ". " + r.Prompt)
	}
	blind := Written(a, instruction, string(text))
	seeing := slices.Clone(blind)
	seeing[1].Images = images
	ctx = choosing.WithAccount(ctx, a)
	parsed, err := reply{}, choosing.ErrCloudOut
	if len(images) > 0 {
		parsed, err = asking.Write(ctx, seeing, s.Texts().AskCloudVision, check)
		if errors.Is(err, choosing.ErrCloudOut) {
			if model, ok := s.Assistant.LocalVision(ctx, models, true); ok {
				parsed, err = choosing.WriteAs(ctx, s.Texts(), a, s.Assistant.Named(ctx, model), seeing, check)
			}
		}
	}
	if errors.Is(err, choosing.ErrCloudOut) {
		parsed, err = asking.Write(ctx, blind, s.Texts().AskCloud, check)
	}
	if errors.Is(err, choosing.ErrCloudOut) {
		var model string
		if model, err = s.Texts().LocalModel(ctx, a, ""); err == nil {
			parsed, err = choosing.WriteAs(ctx, s.Texts(), a, model, blind, check)
		}
	}
	out.Name, out.Brief, out.Look, out.Prompt = parsed.Name, parsed.Brief, parsed.Look, parsed.Prompt
	return err
}

func (s *Service) MoodboardTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args moodboardRequest
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return Refused(s.ServeMoodboard(ctx, a, args))
}
