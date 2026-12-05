package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

func (s Services) galleryTools() map[string]Tool {
	return map[string]Tool{
		"search": {Title: "Search Gallery", Call: s.search, InputSchema: schemaFor(`
"query":{"type":"string","description":"Words from prompts, titles and notes."},
"kind":{"enum":["image","video"]},
"verdict":{"enum":["like","dislike","neutral"]},
"models":{"type":"array","items":{"type":"string"}},
"source":{"type":"string","description":"Where items came from, such as upload, frame or edit."},
"review":{"enum":["pending","reviewed","reported"]},
"favourite":{"type":"boolean"},
"viewed":{"type":"boolean"},
"set":{"type":"string"},
"collection":{"type":"string"},
"from":{"type":"string","description":"YYYY-MM-DD"},
"until":{"type":"string","description":"YYYY-MM-DD, exclusive"},
"trash":{"type":"boolean"},
"sort":{"enum":["newest","oldest"]},
"view":{"type":"string","description":"A saved gallery view's name; other filters add to it."},
"sets":{"type":"boolean","description":"List result sets instead of items."},
"limit":{"type":"integer","minimum":1,"maximum":50}`, ""),
			Description: "Search the user's gallery with filters or a saved view, or list result sets and saved views. Returns items with signed links."},
		"gallery": {Title: "Manage Gallery", Mutates: true, Destructive: true, Call: s.gallery, InputSchema: schemaFor(`
"action":{"enum":["get","like","dislike","clear_rating","favourite","unfavourite","viewed","trash","restore","edit","report","review","versions","export","save_frame","video_edit"]},
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":50},
"title":{"type":"string"},
"notes":{"type":"string"},
"issue":{"type":"string","description":"report: what is wrong, such as Hands: six fingers."},
"review":{"enum":["pending","reviewed","reported"]},
"at":{"type":"number","description":"save_frame: seconds into the video."},
"edit":{"enum":["reverse","loop","smooth","slow"],"description":"video_edit: the edit to make."}`, `"action","ids"`),
			Description: "Act on gallery items: read, like, dislike, favourite, mark viewed, trash or restore, edit the title and notes, report an issue, set review state, read versions, export a ZIP link, save a video frame or edit a video."},
	}
}

type searchArgs struct {
	Query      string   `json:"query"`
	Kind       string   `json:"kind"`
	Verdict    string   `json:"verdict"`
	Models     []string `json:"models"`
	Source     string   `json:"source"`
	Review     string   `json:"review"`
	Favourite  *bool    `json:"favourite"`
	Viewed     *bool    `json:"viewed"`
	Set        string   `json:"set"`
	Collection string   `json:"collection"`
	From       string   `json:"from"`
	Until      string   `json:"until"`
	Trash      bool     `json:"trash"`
	Sort       string   `json:"sort"`
	View       string   `json:"view"`
	Sets       bool     `json:"sets"`
	Limit      int      `json:"limit"`
}

func (s Services) search(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args searchArgs
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Limit == 0 {
		args.Limit = 12
	}
	if args.Limit < 1 || args.Limit > 50 || len(args.Query) > 512 {
		return nil, invalid("keep the query under 512 bytes and the limit from 1 to 50")
	}
	if args.Sets {
		return s.Store.Sets(ctx, a.ID, "", args.Limit)
	}
	filter := store.GalleryFilter{}
	views, err := s.Store.Views(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	if args.View != "" {
		found := false
		for _, view := range views {
			if strings.EqualFold(view.Name, args.View) {
				found = json.Unmarshal(view.Filters, &filter) == nil
			}
		}
		if !found {
			return nil, invalid("no saved view is named " + args.View)
		}
	}
	text := func(target *string, value string) {
		if value != "" {
			*target = value
		}
	}
	text(&filter.Search, args.Query)
	text(&filter.Kind, args.Kind)
	text(&filter.Verdict, args.Verdict)
	text(&filter.Source, args.Source)
	text(&filter.Review, args.Review)
	text(&filter.Set, args.Set)
	text(&filter.Collection, args.Collection)
	text(&filter.Sort, args.Sort)
	if len(args.Models) > 0 {
		filter.Models = args.Models
	}
	if args.Favourite != nil {
		filter.Favourite = args.Favourite
	}
	if args.Viewed != nil {
		filter.Viewed = args.Viewed
	}
	filter.Trash = filter.Trash || args.Trash
	for value, target := range map[string]**int64{args.From: &filter.From, args.Until: &filter.Until} {
		if value == "" {
			continue
		}
		day, err := time.Parse(time.DateOnly, value)
		if err != nil {
			return nil, invalid("give dates as YYYY-MM-DD")
		}
		ms := day.UnixMilli()
		*target = &ms
	}
	items, err := s.Store.Gallery(ctx, a.ID, filter, nil, args.Limit)
	if err != nil {
		return nil, err
	}
	out := make([]any, 0, len(items))
	for _, m := range items {
		out = append(out, mediaResult(m))
	}
	names := make([]string, 0, len(views))
	for _, view := range views {
		names = append(names, view.Name)
	}
	return map[string]any{"items": out, "savedViews": names}, nil
}

type galleryArgs struct {
	Action string   `json:"action"`
	IDs    []int64  `json:"ids"`
	Title  *string  `json:"title"`
	Notes  *string  `json:"notes"`
	Issue  string   `json:"issue"`
	Review string   `json:"review"`
	At     *float64 `json:"at"`
	Edit   string   `json:"edit"`
}

func (s Services) gallery(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args galleryArgs
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !store.ValidSelection(args.IDs) || len(args.IDs) > 50 {
		return nil, invalid("name one to 50 distinct items")
	}
	switch args.Action {
	case "export":
		items, err := s.Store.VisibleMedia(ctx, a.ID, args.IDs)
		if err != nil {
			return nil, err
		}
		ids := make([]string, 0, len(items))
		for _, item := range items {
			ids = append(ids, strconv.FormatInt(item.ID, 10))
		}
		return map[string]string{"archive": "/api/gallery/export?ids=" + url.QueryEscape(strings.Join(ids, ","))}, nil
	case "save_frame", "video_edit", "edit", "versions":
		if len(args.IDs) != 1 {
			return nil, invalid(args.Action + " takes one item")
		}
	}
	results := []any{}
	for _, id := range args.IDs {
		result, err := s.galleryAction(ctx, a, id, args)
		if err != nil {
			if errors.Is(err, ErrToolArguments) {
				return nil, err
			}
			results = append(results, map[string]any{"id": id, "error": refusalText(err)})
			continue
		}
		results = append(results, result)
	}
	return results, nil
}

// refusalText is the reason one item of several failed.
func refusalText(err error) string {
	var refused ToolError
	switch {
	case errors.As(err, &refused):
		return refused.Message
	case errors.Is(err, media.ErrFrame), errors.Is(err, media.ErrVideoEdit):
		return err.Error()
	}
	return "Studio could not find or change this item"
}

func (s Services) galleryAction(ctx context.Context, a store.Account, id int64, args galleryArgs) (any, error) {
	verdict := func(value *string) (any, error) {
		item, err := s.Store.Verdict(ctx, a.ID, id, value)
		if err == nil {
			s.PublishCore(a.ID, "media.verdict", item)
		}
		return mediaResult(item), err
	}
	mark := func(marks store.MediaMarks) (any, error) {
		item, err := s.Store.MarkMedia(ctx, a.ID, id, marks)
		if err == nil {
			s.PublishCore(a.ID, "media.marked", item)
		}
		return mediaResult(item), err
	}
	yes, no := true, false
	switch args.Action {
	case "get":
		item, err := s.Store.Media(ctx, a.ID, id)
		if err == nil && item.DeletedAt != nil {
			return map[string]any{"media": item, "trashed": true}, nil
		}
		return mediaResult(item), err
	case "like", "dislike":
		return verdict(&args.Action)
	case "clear_rating":
		neutral := "neutral"
		return verdict(&neutral)
	case "favourite", "unfavourite":
		if args.Action == "favourite" {
			return mark(store.MediaMarks{Favourite: &yes})
		}
		return mark(store.MediaMarks{Favourite: &no})
	case "viewed":
		return mark(store.MediaMarks{Viewed: &yes})
	case "review":
		if args.Review != "pending" && args.Review != "reviewed" && args.Review != "reported" {
			return nil, invalid("choose pending, reviewed or reported")
		}
		return mark(store.MediaMarks{Review: &args.Review})
	case "report":
		issue := strings.TrimSpace(args.Issue)
		if issue == "" || len(issue) > 4096 {
			return nil, invalid("describe the issue in under 4 KiB")
		}
		item, err := s.Store.ReportMedia(ctx, a.ID, id, issue)
		if err == nil {
			s.PublishCore(a.ID, "media.verdict", item)
			s.PublishCore(a.ID, "media.marked", item)
		}
		return mediaResult(item), err
	case "trash":
		return map[string]any{"id": id, "trashed": true}, s.Media.Trash(ctx, a.ID, id)
	case "restore":
		item, err := s.Media.Restore(ctx, a.ID, id)
		return mediaResult(item), err
	case "edit":
		if args.Title == nil && args.Notes == nil || args.Title != nil && len(*args.Title) > media.MaxTitle || args.Notes != nil && len(*args.Notes) > 16<<10 {
			return nil, invalid("give a title or notes within their length limits")
		}
		item, err := s.Store.EditMedia(ctx, a.ID, id, args.Title, args.Notes)
		if err == nil {
			s.PublishCore(a.ID, "media.updated", item)
		}
		return mediaResult(item), err
	case "versions":
		if _, err := s.Store.Media(ctx, a.ID, id); err != nil {
			return nil, err
		}
		versions, err := s.Store.Versions(ctx, a.ID, id)
		out := make([]any, 0, len(versions))
		for _, v := range versions {
			out = append(out, mediaResult(v))
		}
		return out, err
	case "save_frame", "video_edit":
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			return nil, err
		}
		if item.Kind != "video" || item.DeletedAt != nil {
			return nil, ToolError{"Choose an available video"}
		}
		if args.Action == "video_edit" {
			edited, err := s.Media.EditVideo(ctx, item, args.Edit)
			return mediaResult(edited), err
		}
		if args.At == nil || *args.At < 0 || item.Duration > 0 && *args.At >= item.Duration {
			return nil, invalid(fmt.Sprintf("give at in seconds, within the video's %.1f seconds", item.Duration))
		}
		frame, err := s.Media.SaveFrame(ctx, item, *args.At)
		return mediaResult(frame), err
	}
	return nil, invalid("unknown gallery action")
}
