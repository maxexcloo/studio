package civitai

import (
	"cmp"
	"context"
	"encoding/json"
	"math"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/saves"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/wording"
)

// toolPage is the most models or media a tool lists at once.
const toolPage = 20

// The actions of Civitai's tools.
var readActions = []string{"models", "model", "media", "metadata", "comments", "base_models", "liked", "saved", "hidden", "sync"}
var saveActions = []string{"like", "unlike", "create_list", "rename_list", "delete_list", "save", "unsave", "sync", "import", "hide", "unhide"}

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"civitai": {Title: "Civitai", Call: s.readTool, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(readActions...)+`,"description":"models searches models; model reads one with its versions; media lists images or videos; metadata reads how one was made, with its models and LoRAs; comments on a model or media; base_models names the base_model filters; liked lists a page of the liked models, images and videos, newest first, with the collections on the first page; saved the creators followed and the models and searches saved; hidden what the user hid; sync the link to the user's Civitai account."},
"id":{"type":"integer","description":"model, metadata and comments: the model or media."},
"query":{"type":"string","description":"models: words to search for."},
"kind":{"type":"string","description":"models: model, lora, locon, dora, embedding, controlnet, upscaler, vae or workflow; media: image or video; comments: model or media."},
"base_model":{"type":"string","description":"models and media: a base model, as base_models names it."},
"username":{"type":"string","description":"models and media: one creator's."},
"tag":{"type":"string","description":"models: a tag."},
"model":{"type":"integer","description":"media: made with this model."},
"version":{"type":"integer","description":"media: made with this model version."},
"sort":{"type":"string","description":"models: Highest Rated, Most Liked, Most Downloaded, Most Collected, Newest or Oldest; media: Most Reactions, Most Comments, Most Collected, Newest or Oldest."},
"period":{"enum":["AllTime","Year","Month","Week","Day"],"description":"models and media: the time the sort covers."},
"cursor":{"type":"string","description":"models, media, comments and liked: the nextCursor of the previous page."},
"page":{"type":"integer","description":"models and media: the page, where no cursor is given."}`, `"action"`),
			Description: "Browse Civitai: search models and read one, list images and videos with their prompts and how one was made, read comments, and list what the user likes, their collections, and the creators, models and searches they saved."},
		"civitai_save": {Title: "Like & Import From Civitai", Mutates: true, Call: s.saveTool, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(saveActions...)+`,"description":"like likes items, with a note, adding them to collection add and taking them out of from (both moves them; they stay liked); unlike takes them out of Liked and every collection; hide (Dislike) keeps an item (by id) or a creator (by username) out of the user's listings, and unhide brings it back; create_list, rename_list or delete_list, a collection (its items stay liked); save keeps a creator (Follow), a model or a search to come back to under models, images and videos alike, or renames a saved search, and unsave drops it; sync the user's Civitai account now; import an image or video into the gallery with its prompt, by id, or several by ids, such as a model version's media."},
"kind":{"enum":["model","media","creator","search"],"description":"like and unlike: what the ids are, model or media; hide and unhide: media, model or creator, as id or username names it; save and unsave: creator, model or search."},
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":200,"description":"like and unlike: the models or media; import: the images and videos."},
"note":{"type":"string","description":"like: replaces the items' note."},
"add":{"type":"integer","description":"like: the collection to add them to."},
"from":{"type":"integer","description":"like: the collection to take them out of."},
"list":{"type":"integer","description":"rename_list and delete_list: the collection."},
"name":{"type":"string","description":"create_list, rename_list and saving a search: the name; hide: what the Hidden list calls it."},
"username":{"type":"string","description":"save, unsave, hide and unhide: the creator."},
"search":{"type":"string","description":"save and unsave: the search as a query of q (words) or tag, with username or modelId to look through one creator's or model's, such as q=moss+garden&username=someone."},
"id":{"type":"integer","description":"import: the image or video; hide and unhide: the model or media; save and unsave: the model."}`, `"action"`),
			Description: "Like or hide Civitai models, images and videos and sort them into collections, hide creators, save creators, models and searches, sync with the user's Civitai account, or import images and videos, a model's examples included, into the gallery with their prompts and settings."},
		"civitai_look":    s.browse.Tool(),
		"civitai_post":    s.posts.Tool(),
		"civitai_install": s.loras.Tool(),
	}
}

// toolModel is a model as a tool lists it.
type toolModel struct {
	ID          int64         `json:"id"`
	Name        string        `json:"name"`
	Type        string        `json:"type"`
	Creator     string        `json:"creator,omitempty"`
	Downloads   int64         `json:"downloads,omitempty"`
	Likes       int64         `json:"likes,omitempty"`
	Tags        []string      `json:"tags,omitempty"`
	Licence     string        `json:"licence,omitempty"`
	Description string        `json:"description,omitempty"`
	Link        string        `json:"link"`
	Versions    []toolVersion `json:"versions"`
}

type toolVersion struct {
	ID           int64    `json:"id"`
	Name         string   `json:"name,omitempty"`
	BaseModel    string   `json:"baseModel,omitempty"`
	TrainedWords []string `json:"trainedWords,omitempty"`
	EarlyAccess  bool     `json:"earlyAccess,omitempty"`
	Imported     bool     `json:"imported,omitempty"`
	LibraryID    string   `json:"libraryId,omitempty"`
	// Media is the version's example images, by the IDs the media action takes.
	Media []int64 `json:"media,omitempty"`
}

// shortModel is a model as a tool lists it, with at most `media` of each version's images and videos.
func shortModel(m browse.Model, media int) toolModel {
	out := toolModel{ID: m.ID, Name: m.Name, Type: m.Type, Tags: m.Tags, Licence: m.Licence,
		Description: wording.Truncate(m.Description, 1500), Link: browse.ModelURL(m.ID), Versions: []toolVersion{}}
	if m.Creator != nil {
		out.Creator = m.Creator.Username
	}
	if m.Stats != nil {
		out.Downloads, out.Likes = m.Stats.Downloads, m.Stats.Likes
	}
	for _, v := range m.Versions {
		version := toolVersion{ID: v.ID, Name: v.Name, BaseModel: v.BaseModel, TrainedWords: v.TrainedWords,
			EarlyAccess: v.EarlyAccess || browse.Early(v), Imported: v.Imported, LibraryID: v.LibraryID}
		for _, image := range v.Images[:min(len(v.Images), media)] {
			if image.ID > 0 {
				version.Media = append(version.Media, image.ID)
			}
		}
		out.Versions = append(out.Versions, version)
	}
	return out
}

// toolMedia is an image or video as a tool lists it.
type toolMedia struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	Username  string `json:"username,omitempty"`
	BaseModel string `json:"baseModel,omitempty"`
	Prompt    string `json:"prompt,omitempty"`
	Model     string `json:"model,omitempty"`
	Likes     int64  `json:"likes,omitempty"`
	Link      string `json:"link"`
	// MediaID is the gallery item, once imported.
	MediaID int64 `json:"mediaId,omitempty"`
}

func (s *service) readTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action    string `json:"action"`
		ID        int64  `json:"id"`
		Query     string `json:"query"`
		Kind      string `json:"kind"`
		BaseModel string `json:"base_model"`
		Username  string `json:"username"`
		Tag       string `json:"tag"`
		Model     int64  `json:"model"`
		Version   int64  `json:"version"`
		Sort      string `json:"sort"`
		Period    string `json:"period"`
		Cursor    string `json:"cursor"`
		Page      int    `json:"page"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	shared := browse.Filters{Limit: strconv.Itoa(toolPage), Page: strconv.Itoa(args.Page), Cursor: args.Cursor, Sort: args.Sort,
		Period: args.Period, Username: args.Username}
	if args.BaseModel != "" {
		shared.BaseModels = []string{args.BaseModel}
	}
	switch args.Action {
	case "models":
		shared.Tag = args.Tag
		in := browse.ModelFilters{Filters: shared, Query: args.Query}
		if args.Kind != "" {
			in.Kinds = []string{args.Kind}
		}
		page, err := s.browse.Models(ctx, a, in)
		if err != nil {
			return nil, err
		}
		items := []toolModel{}
		for _, m := range page.Items {
			items = append(items, shortModel(m, 4))
		}
		return map[string]any{"items": items, "hasNext": page.HasNext, "nextCursor": page.Next}, nil
	case "model":
		m, err := s.browse.Detail(ctx, a, browse.ModelRef{ID: args.ID})
		if err != nil {
			return nil, err
		}
		return shortModel(m, math.MaxInt), nil
	case "media":
		in := browse.MediaFilters{Filters: shared, Kind: args.Kind}
		if args.Model > 0 {
			in.ModelID = strconv.FormatInt(args.Model, 10)
		}
		if args.Version > 0 {
			in.VersionID = strconv.FormatInt(args.Version, 10)
		}
		page, err := s.browse.Browse(ctx, a, in)
		if err != nil {
			return nil, err
		}
		items := []toolMedia{}
		for _, each := range page.Items[:min(len(page.Items), toolPage)] {
			shown := toolMedia{ID: each.ID, Kind: each.Kind, Username: each.Username, BaseModel: each.BaseModel, Link: each.Source, MediaID: each.MediaID}
			if each.Generation != nil {
				shown.Prompt, shown.Model = wording.Truncate(each.Generation.Prompt, 500), each.Generation.Model
			}
			if each.Stats != nil {
				shown.Likes = each.Stats.Likes + each.Stats.Hearts
			}
			items = append(items, shown)
		}
		return map[string]any{"items": items, "hasNext": page.HasNext, "nextCursor": page.Next}, nil
	case "metadata":
		return s.browse.Metadata(ctx, a, browse.MediaRef{ID: args.ID})
	case "comments":
		page, err := s.browse.Comments(ctx, a, browse.CommentFilters{Kind: args.Kind, ID: strconv.FormatInt(args.ID, 10), Cursor: args.Cursor})
		if err != nil {
			return nil, err
		}
		for i := range page.Items {
			page.Items[i].Body = wording.Truncate(page.Items[i].Body, 500)
		}
		return page, nil
	case "base_models":
		return s.browse.Enums(ctx, a, plugin.None{})
	case "liked":
		return s.liked(ctx, a, args.Cursor)
	case "saved":
		return s.browse.ListPlaces(ctx, a, plugin.None{})
	case "hidden":
		return s.hiding.Listing(ctx, a, plugin.None{})
	case "sync":
		return s.account.Sync(ctx, a, plugin.None{})
	}
	return nil, plugin.Choose(readActions)
}

// liked is a page of what the account likes, the first beside its collections.
func (s *service) liked(ctx context.Context, a accounts.Account, cursor string) (any, error) {
	all, err := s.saves.Bookmarks(ctx, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	items, next, err := plugin.LikedPage(all.Items, cursor, func(b saves.Bookmark) (int64, string) {
		return b.SavedAt, b.Kind + ":" + strconv.FormatInt(b.ID, 10)
	})
	if err != nil {
		return nil, err
	}
	page := map[string]any{"items": items, "hasNext": next != "", "nextCursor": next}
	if cursor == "" {
		page["lists"] = all.Lists
	}
	return page, nil
}

func (s *service) saveTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string  `json:"action"`
		Kind     string  `json:"kind"`
		IDs      []int64 `json:"ids"`
		Note     *string `json:"note"`
		Add      int64   `json:"add"`
		From     int64   `json:"from"`
		List     int64   `json:"list"`
		Name     string  `json:"name"`
		Username string  `json:"username"`
		Search   string  `json:"search"`
		ID       int64   `json:"id"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	list := saves.ListRef{ID: args.List}
	switch args.Action {
	case "like", "unlike":
		if len(args.IDs) == 0 || len(args.IDs) > browse.MaxIDs {
			return nil, plugin.ToolError{Message: "Choose 1 to 200 models or media in ids"}
		}
		// A tool's like keeps what the item shows, as the screens' do.
		var shown map[int64]*saves.SavedMedia
		if args.Action == "like" && args.Kind == "media" {
			shown = s.saves.SavedMedia(ctx, a, args.IDs)
		}
		items := make([]saves.BookmarkEdit, len(args.IDs))
		for i, id := range args.IDs {
			items[i] = saves.BookmarkEdit{Kind: args.Kind, ID: id, Note: args.Note, Media: shown[id]}
			if shown[id] != nil {
				items[i].Prompt = shown[id].Prompt
			}
		}
		return s.saves.ChangeBookmarks(ctx, a, saves.BookmarkChange{Items: items, Remove: args.Action == "unlike", Add: args.Add, From: args.From})
	case "create_list":
		return s.saves.CreateList(ctx, a, saves.ListForm{Name: args.Name})
	case "rename_list":
		return s.saves.RenameList(ctx, a, saves.ListRename{ListRef: list, ListForm: saves.ListForm{Name: args.Name}})
	case "delete_list":
		return s.saves.DeleteList(ctx, a, list)
	case "save", "unsave":
		place := browse.PlaceKey{Kind: args.Kind, Key: args.Search}
		switch args.Kind {
		case "creator":
			place.Key = args.Username
		case "model":
			place.Key = strconv.FormatInt(args.ID, 10)
			args.Name = ""
		}
		if args.Action == "unsave" {
			return s.browse.RemovePlace(ctx, a, place)
		}
		return s.browse.SavePlace(ctx, a, browse.PlaceForm{PlaceKey: place, Name: args.Name})
	case "sync":
		return s.account.SyncNow(ctx, a, plugin.None{})
	case "hide", "unhide":
		key := args.Username
		if args.Kind != "creator" {
			key = strconv.FormatInt(args.ID, 10)
		}
		hidden := plugin.HideKey{Kind: args.Kind, Key: key}
		if args.Action == "unhide" {
			return s.hiding.Unhide(ctx, a, hidden)
		}
		body := plugin.Hide{Name: cmp.Or(args.Name, key)}
		if args.Kind == "media" && args.ID > 0 {
			body.Prompt = s.mediaPrompt(ctx, a, args.ID)
		}
		return s.hiding.Hide(ctx, a, plugin.HideForm{HideKey: hidden, Hide: body})
	case "import":
		if len(args.IDs) > browse.MaxIDs {
			return nil, plugin.ToolError{Message: "Import at most 200 images or videos at a time"}
		}
		if len(args.IDs) > 0 {
			return s.saves.ImportSeveral(ctx, a, args.IDs), nil
		}
		return s.saves.ImportMedia(ctx, a, browse.MediaRef{ID: args.ID})
	}
	return nil, plugin.Choose(saveActions)
}

// mediaPrompt is what a Civitai image or video was made from, which the screen sends with a bookmark
// so Taste learns from it, or "" when Civitai doesn't say.
func (s *service) mediaPrompt(ctx context.Context, a accounts.Account, id int64) string {
	if m := s.saves.SavedMedia(ctx, a, []int64{id})[id]; m != nil {
		return m.Prompt
	}
	return ""
}
