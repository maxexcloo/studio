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
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/seeing"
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
	names := make([]string, len(out.LoRAs))
	for i, pick := range out.LoRAs {
		names[i] = pick.Name
	}
	loaded, err := loras.About(ctx, s.Store, a, names)
	if err != nil {
		return err
	}
	about = prompts.Lines(about, target.LoRASelection(loaded, nil))
	pinned := make([]seeing.Pinned, len(items))
	images := make([]string, 0, len(items))
	for i, m := range items {
		pinned[i] = seeing.Pinned{Caption: m.Caption, Prompt: m.Prompt}
		if image, err := s.Media.ThumbnailURL(m, 1<<20); err == nil {
			images = append(images, image)
		}
	}
	told, err := seeing.Told(pinned)
	if err != nil {
		return err
	}
	steering, unwanted, err := s.Writing(ctx, a.ID, "writing", told)
	if err != nil {
		return err
	}
	look, err := s.reader(a).Board(ctx, seeing.Board{Told: told, Images: images, Model: out.Model, About: about, Steering: steering, Unwanted: unwanted})
	out.Name, out.Brief, out.Look, out.Prompt = look.Name, look.Brief, look.Look, look.Prompt
	return err
}

func (s *Service) MoodboardTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args moodboardRequest
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return Refused(s.ServeMoodboard(ctx, a, args))
}
