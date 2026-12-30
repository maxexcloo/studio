package browse

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// lookMedia is a Civitai image or video inspected with vision.
type lookMedia struct {
	ID        int64          `json:"id,omitempty"`
	Kind      string         `json:"kind"`
	Username  string         `json:"username,omitempty"`
	BaseModel string         `json:"baseModel,omitempty"`
	Model     string         `json:"model,omitempty"`
	Prompt    string         `json:"prompt,omitempty"`
	LoRAs     []lookResource `json:"loras,omitempty"`
	Link      string         `json:"link,omitempty"`
	MediaID   int64          `json:"mediaId,omitempty"`
	Image     string         `json:"image,omitempty"`
}

type lookResource struct {
	VersionID int64   `json:"versionId,omitempty"`
	Name      string  `json:"name,omitempty"`
	BaseModel string  `json:"baseModel,omitempty"`
	Weight    float64 `json:"weight,omitempty"`
}

func (s *Service) lookTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		IDs     []int64 `json:"ids"`
		Model   int64   `json:"model"`
		Version int64   `json:"version"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Model < 0 || args.Version < 0 {
		return nil, plugin.ToolError{Message: "Choose a valid Civitai model or version ID"}
	}
	modes := 0
	if len(args.IDs) > 0 {
		modes++
	}
	if args.Model > 0 {
		modes++
	}
	if args.Version > 0 {
		modes++
	}
	if modes != 1 {
		return nil, plugin.ToolError{Message: "Pass one of ids (up to six), model, or version"}
	}
	var items []Item
	switch {
	case len(args.IDs) > 0:
		seen := map[int64]bool{}
		ids := make([]int64, 0, len(args.IDs))
		rawIDs := make([]string, 0, len(args.IDs))
		for _, id := range args.IDs {
			if id <= 0 {
				return nil, plugin.ToolError{Message: "Choose valid Civitai media IDs"}
			}
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id)
				rawIDs = append(rawIDs, strconv.FormatInt(id, 10))
			}
		}
		if len(ids) > plugin.MaxLook {
			return nil, plugin.ToolError{Message: "Choose one to six Civitai media IDs"}
		}
		page, err := s.Browse(ctx, a, MediaFilters{Filters: Filters{IDs: rawIDs}})
		if err != nil {
			return nil, err
		}
		byID := make(map[int64]Item, len(page.Items))
		for _, each := range page.Items {
			byID[each.ID] = each
		}
		for _, id := range ids {
			if each, ok := byID[id]; ok {
				items = append(items, each)
			}
		}
		if len(items) == 0 {
			return nil, plugin.ToolError{Message: "Civitai media not found"}
		}
	case args.Model > 0:
		page, err := s.Browse(ctx, a, MediaFilters{Filters: Filters{Limit: strconv.Itoa(plugin.MaxLook)}, ModelID: strconv.FormatInt(args.Model, 10)})
		if err != nil {
			return nil, err
		}
		items = page.Items[:min(len(page.Items), plugin.MaxLook)]
		if len(items) == 0 {
			m, err := s.Detail(ctx, a, ModelRef{args.Model})
			if err != nil {
				return nil, err
			}
			creator := ""
			if m.Creator != nil {
				creator = m.Creator.Username
			}
			for _, v := range m.Versions {
				items = appendVersionImages(items, v.Images, creator, v.BaseModel, plugin.MaxLook)
				if len(items) >= plugin.MaxLook {
					break
				}
			}
		}
		if len(items) == 0 {
			return nil, plugin.ToolError{Message: "No Civitai media found for that model"}
		}
	case args.Version > 0:
		page, err := s.Browse(ctx, a, MediaFilters{Filters: Filters{Limit: strconv.Itoa(plugin.MaxLook)}, VersionID: strconv.FormatInt(args.Version, 10)})
		if err != nil {
			return nil, err
		}
		items = page.Items[:min(len(page.Items), plugin.MaxLook)]
		if len(items) == 0 {
			v, err := s.LoadVersion(ctx, a, args.Version)
			if err != nil {
				return nil, err
			}
			levels, _ := site.RatingLevels("", a)
			allowed := slices.DeleteFunc(slices.Clone(v.Images), func(img versionImage) bool {
				return site.LevelBits(strings.Trim(string(img.NSFWLevel), `"`))&levels == 0
			})
			for k := range allowed {
				if allowed[k].ID == 0 {
					allowed[k].ID = imageID(allowed[k].URL)
				}
			}
			items = appendVersionImages(items, allowed, "", v.BaseModel, plugin.MaxLook)
		}
		if len(items) == 0 {
			return nil, plugin.ToolError{Message: "No Civitai media found for that version"}
		}
	}

	records, pictures := make([]lookMedia, len(items)), make([]plugin.Picture, len(items))
	plugin.Each(len(items), func(i int) {
		each := items[i]
		shown := lookMedia{ID: each.ID, Kind: each.Kind, Username: each.Username, BaseModel: each.BaseModel, Link: each.Source, MediaID: each.MediaID}
		if each.Generation != nil {
			shown.Prompt = radiance.Truncate(each.Generation.Prompt, 500)
			shown.Model = each.Generation.Model
			if len(each.Generation.Resources) > 0 {
				used, _ := s.named(ctx, a, each.Generation.Resources)
				for _, r := range used {
					if madewith.IsLora(r.Type) {
						shown.LoRAs = append(shown.LoRAs, lookResource{VersionID: r.VersionID, Name: r.Name, BaseModel: r.BaseModel, Weight: r.Weight})
					} else if shown.Model == "" && madewith.IsCheckpoint(r.Type) && r.Name != "" {
						shown.Model = r.Name
						shown.BaseModel = cmp.Or(shown.BaseModel, r.BaseModel)
					}
				}
			}
		}
		records[i], pictures[i] = shown, s.site.Picture(each.URL)
	})
	images, missing := plugin.Look(ctx, s.Media, pictures)
	for i, why := range missing {
		records[i].Image = why
	}
	return plugin.Images{Value: map[string]any{"items": records}, Images: images}, nil
}

func appendVersionImages(items []Item, images []versionImage, creator, baseModel string, limit int) []Item {
	for _, img := range images {
		if len(items) >= limit {
			break
		}
		link, err := url.Parse(img.URL)
		if err != nil || link.Scheme != "https" || link.Host == "" || link.User != nil {
			continue
		}
		kind := cmp.Or(strings.ToLower(img.Type), "image")
		if kind != "image" && kind != "video" {
			continue
		}
		source := ""
		if img.ID > 0 {
			source = fmt.Sprintf("https://civitai.com/images/%d", img.ID)
		}
		items = append(items, Item{ID: img.ID, URL: link.String(), Kind: kind, Username: creator, BaseModel: baseModel, Source: source})
	}
	return items
}

// Tool is the tool that shows a text model Civitai's media.
func (s *Service) Tool() plugin.Tool {
	return plugin.Tool{Title: "Look at Civitai Media", ReturnsImages: true, Call: s.lookTool, InputSchema: plugin.Schema(`
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":6,"description":"Up to six Civitai media IDs to look at."},
"model":{"type":"integer","minimum":1,"description":"A Civitai model ID to inspect up to six of its top example media."},
"version":{"type":"integer","minimum":1,"description":"A Civitai model version ID to inspect up to six of its top example media."}`, ""),
		Description: "Look at up to six Civitai images or video previews (by media ids, or a model or version's top examples) alongside their prompts, models and LoRAs."}
}
