package civitai

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// toolPage is the most models or media a tool lists at once.
const toolPage = 20

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"civitai": {Title: "Civitai", Call: s.readTool, InputSchema: plugin.Schema(`
"action":{"enum":["models","model","media","metadata","comments","base_models","bookmarks","follows","pages","hidden","sync"],"description":"models searches models; model reads one with its versions; media lists images or videos; metadata reads how one was made; comments on a model or media; base_models names the base_model filters; bookmarks lists saved items and lists; follows the creators followed; pages the saved pages; hidden what the user hid; sync the link to the user's Civitai account."},
"id":{"type":"integer","description":"model, metadata and comments: the model or media."},
"query":{"type":"string","description":"models: words to search for."},
"kind":{"type":"string","description":"models: model, lora, locon, dora, embedding, controlnet, upscaler, vae or workflow; media: image or video; comments: model or media."},
"base_model":{"type":"string","description":"models and media: a base model, as base_models names it."},
"username":{"type":"string","description":"models and media: one creator's."},
"tag":{"type":"string","description":"models: a tag."},
"model":{"type":"integer","description":"media: made with this model."},
"version":{"type":"integer","description":"media: made with this model version."},
"sort":{"type":"string","description":"models: Highest Rated, Most Downloaded or Newest; media: Most Reactions, Most Comments or Newest."},
"period":{"enum":["AllTime","Year","Month","Week","Day"],"description":"models and media: the time the sort covers."},
"cursor":{"type":"string","description":"The nextCursor of the previous page."},
"page":{"type":"integer","description":"models and media: the page, where no cursor is given."}`, `"action"`),
			Description: "Browse Civitai: search models and read one, list images and videos with their prompts and how one was made, read comments, and list the user's bookmarks, lists, followed creators and saved pages."},
		"civitai_save": {Title: "Save from Civitai", Mutates: true, Call: s.saveTool, InputSchema: plugin.Schema(`
"action":{"enum":["bookmark","unbookmark","create_list","rename_list","delete_list","follow","unfollow","save_page","delete_page","sync","import","hide","unhide"],"description":"bookmark saves items, with a note, adding them to list add and taking them out of from (both moves them); unbookmark removes them; hide keeps an item (by id) or a creator (by username) out of the user's listings, and unhide brings it back; create_list, rename_list or delete_list (its items stay saved); follow or unfollow a creator; save_page saves or renames a listing; delete_page; sync the user's Civitai account now; import an image or video into the gallery with its prompt."},
"kind":{"enum":["model","media","creator"],"description":"bookmark and unbookmark: what the ids are, model or media; hide and unhide: what id or username names."},
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":200,"description":"bookmark and unbookmark: the models or media."},
"note":{"type":"string","description":"bookmark: replaces the items' note."},
"add":{"type":"integer","description":"bookmark: the list to add them to."},
"from":{"type":"integer","description":"bookmark: the list to take them out of."},
"list":{"type":"integer","description":"rename_list and delete_list: the list."},
"name":{"type":"string","description":"create_list, rename_list and save_page: the name; hide: what the Hidden list calls it."},
"username":{"type":"string","description":"follow, unfollow, hide and unhide: the creator."},
"page":{"type":"string","description":"save_page and delete_page: the page's ID, letters, digits, - and _; a new one saves a new page."},
"path":{"type":"string","description":"save_page: the listing, /models, /images or /videos with its filters, such as /models?username=someone&types=lora."},
"id":{"type":"integer","description":"import: the image or video; hide and unhide: the model or media."}`, `"action"`),
			Description: "Bookmark or hide Civitai models, images and videos and sort them into lists, hide creators, follow creators, save listings as pages, sync with the user's Civitai account, or import an image or video into the gallery with its prompt and settings."},
		"civitai_install": {Title: "Install from Civitai", Admin: true, Mutates: true, MCPOnly: true, Call: s.installTool, InputSchema: plugin.Schema(`
"action":{"enum":["install","check_updates"],"description":"install a LoRA version into the Library; check_updates looks for newer versions of the Library's Civitai LoRAs."},
"version":{"type":"integer","description":"install: the model version, from civitai's model action."},
"replaces":{"type":"string","description":"install: the Library LoRA this version updates."}`, `"action"`),
			Description: "Install a Civitai LoRA version into the Library, or check the Library's Civitai LoRAs for newer versions. Only when the user asks; never poll."},
	}
}

// invoke calls one of the plugin's handlers as the screens do and reads its answer as T.
func invoke[T any](ctx context.Context, handler func(http.ResponseWriter, *http.Request, store.Account), a store.Account,
	method, path string, values map[string]string, body any) (T, error) {
	var out T
	answer, err := plugin.Invoke(ctx, handler, a, method, path, values, body)
	if err != nil {
		return out, err
	}
	raw, err := json.Marshal(answer)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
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

func shortModel(m model) toolModel {
	out := toolModel{ID: m.ID, Name: m.Name, Type: m.Type, Tags: m.Tags, Licence: m.Licence,
		Description: radiance.Truncate(m.Description, 1500), Link: modelURL(m.ID), Versions: []toolVersion{}}
	if m.Creator != nil {
		out.Creator = m.Creator.Username
	}
	if m.Stats != nil {
		out.Downloads, out.Likes = m.Stats.Downloads, m.Stats.Likes
	}
	for _, v := range m.Versions {
		version := toolVersion{ID: v.ID, Name: v.Name, BaseModel: v.BaseModel, TrainedWords: v.TrainedWords,
			EarlyAccess: v.EarlyAccess || early(v), Imported: v.Imported, LibraryID: v.LibraryID}
		for _, image := range v.Images[:min(len(v.Images), 4)] {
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

func (s *service) readTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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
	values := map[string]string{"id": strconv.FormatInt(args.ID, 10)}
	query := url.Values{"limit": {strconv.Itoa(toolPage)}}
	for name, value := range map[string]string{"baseModel": args.BaseModel, "username": args.Username, "sort": args.Sort,
		"period": args.Period, "cursor": args.Cursor} {
		if value != "" {
			query.Set(name, value)
		}
	}
	if args.Page > 0 {
		query.Set("page", strconv.Itoa(args.Page))
	}
	switch args.Action {
	case "models":
		for name, value := range map[string]string{"q": args.Query, "kind": args.Kind, "tag": args.Tag} {
			if value != "" {
				query.Set(name, value)
			}
		}
		page, err := invoke[struct {
			Items      []model
			HasNext    bool
			NextCursor string
		}](ctx, s.models, a, http.MethodGet, "/?"+query.Encode(), nil, nil)
		if err != nil {
			return nil, err
		}
		items := []toolModel{}
		for _, m := range page.Items {
			items = append(items, shortModel(m))
		}
		return map[string]any{"items": items, "hasNext": page.HasNext, "nextCursor": page.NextCursor}, nil
	case "model":
		m, err := invoke[model](ctx, s.detail, a, http.MethodGet, "/", values, nil)
		if err != nil {
			return nil, err
		}
		return shortModel(m), nil
	case "media":
		if args.Kind != "" {
			query.Set("kind", args.Kind)
		}
		if args.Model > 0 {
			query.Set("modelId", strconv.FormatInt(args.Model, 10))
		}
		if args.Version > 0 {
			query.Set("versionId", strconv.FormatInt(args.Version, 10))
		}
		page, err := invoke[mediaPage](ctx, s.browse, a, http.MethodGet, "/?"+query.Encode(), nil, nil)
		if err != nil {
			return nil, err
		}
		items := []toolMedia{}
		for _, each := range page.Items[:min(len(page.Items), toolPage)] {
			shown := toolMedia{ID: each.ID, Kind: each.Kind, Username: each.Username, BaseModel: each.BaseModel, Link: each.Source, MediaID: each.MediaID}
			if each.Generation != nil {
				shown.Prompt, shown.Model = radiance.Truncate(each.Generation.Prompt, 500), each.Generation.Model
			}
			if each.Stats != nil {
				shown.Likes = each.Stats.Likes + each.Stats.Hearts
			}
			items = append(items, shown)
		}
		return map[string]any{"items": items, "hasNext": page.HasNext, "nextCursor": page.Next}, nil
	case "metadata":
		return plugin.Invoke(ctx, s.metadata, a, http.MethodGet, "/", values, nil)
	case "comments":
		page, err := invoke[commentPage](ctx, s.comments, a, http.MethodGet,
			"/?"+url.Values{"kind": {args.Kind}, "id": {values["id"]}, "cursor": {args.Cursor}}.Encode(), nil, nil)
		if err != nil {
			return nil, err
		}
		for i := range page.Items {
			page.Items[i].Body = radiance.Truncate(page.Items[i].Body, 500)
		}
		return page, nil
	case "base_models":
		return plugin.Invoke(ctx, s.enums, a, http.MethodGet, "/", nil, nil)
	case "bookmarks":
		return plugin.Invoke(ctx, s.bookmarks, a, http.MethodGet, "/", nil, nil)
	case "follows":
		return plugin.Invoke(ctx, s.listFollows, a, http.MethodGet, "/", nil, nil)
	case "pages":
		return plugin.Invoke(ctx, s.listPages, a, http.MethodGet, "/", nil, nil)
	case "hidden":
		return plugin.Invoke(ctx, s.listHides, a, http.MethodGet, "/", nil, nil)
	case "sync":
		return plugin.Invoke(ctx, s.sync, a, http.MethodGet, "/", nil, nil)
	}
	return nil, plugin.Choose([]string{"models", "model", "media", "metadata", "comments", "base_models", "bookmarks", "follows", "pages", "hidden", "sync"})
}

func (s *service) saveTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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
		Page     string  `json:"page"`
		Path     string  `json:"path"`
		ID       int64   `json:"id"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	list := map[string]string{"id": strconv.FormatInt(args.List, 10)}
	switch args.Action {
	case "bookmark", "unbookmark":
		if len(args.IDs) == 0 {
			return nil, plugin.ToolError{Message: "Choose the models or media in ids"}
		}
		items := make([]bookmarkEdit, len(args.IDs))
		for i, id := range args.IDs {
			items[i] = bookmarkEdit{Kind: args.Kind, ID: id, Note: args.Note}
			if args.Action == "bookmark" && args.Kind == "media" {
				items[i].Prompt = s.mediaPrompt(ctx, a, id)
			}
		}
		body := map[string]any{"items": items, "remove": args.Action == "unbookmark", "add": args.Add, "from": args.From}
		if _, err := plugin.Invoke(ctx, s.changeBookmarks, a, http.MethodPost, "/", nil, body); err != nil {
			return nil, err
		}
		return plugin.Invoke(ctx, s.bookmarks, a, http.MethodGet, "/", nil, nil)
	case "create_list":
		return plugin.Invoke(ctx, s.saveList, a, http.MethodPost, "/", nil, map[string]string{"name": args.Name})
	case "rename_list":
		return plugin.Invoke(ctx, s.saveList, a, http.MethodPut, "/", list, map[string]string{"name": args.Name})
	case "delete_list":
		return plugin.Invoke(ctx, s.deleteList, a, http.MethodDelete, "/", list, nil)
	case "follow":
		return plugin.Invoke(ctx, s.follow, a, http.MethodPut, "/", map[string]string{"username": args.Username}, nil)
	case "unfollow":
		return plugin.Invoke(ctx, s.unfollow, a, http.MethodDelete, "/", map[string]string{"username": args.Username}, nil)
	case "save_page":
		return plugin.Invoke(ctx, s.savePage, a, http.MethodPut, "/", map[string]string{"id": args.Page}, map[string]string{"name": args.Name, "path": args.Path})
	case "delete_page":
		return plugin.Invoke(ctx, s.deletePage, a, http.MethodDelete, "/", map[string]string{"id": args.Page}, nil)
	case "sync":
		return plugin.Invoke(ctx, s.syncNow, a, http.MethodPost, "/", nil, nil)
	case "hide", "unhide":
		key := args.Username
		if args.Kind != "creator" {
			key = strconv.FormatInt(args.ID, 10)
		}
		hidden := map[string]string{"kind": args.Kind, "key": key}
		if args.Action == "unhide" {
			return plugin.Invoke(ctx, s.changeHide, a, http.MethodDelete, "/", hidden, nil)
		}
		return plugin.Invoke(ctx, s.changeHide, a, http.MethodPut, "/", hidden, plugin.Hide{Name: cmp.Or(args.Name, key)})
	case "import":
		return plugin.Invoke(ctx, s.importMedia, a, http.MethodPost, "/", map[string]string{"id": strconv.FormatInt(args.ID, 10)}, nil)
	}
	return nil, plugin.Choose([]string{"bookmark", "unbookmark", "create_list", "rename_list", "delete_list", "follow", "unfollow", "hide", "unhide",
		"save_page", "delete_page", "sync", "import"})
}

func (s *service) installTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string `json:"action"`
		Version  int64  `json:"version"`
		Replaces string `json:"replaces"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	actions := []string{"install", "check_updates"}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.Choose(actions)
	}
	if args.Action == "check_updates" {
		return plugin.Invoke(ctx, s.checkNow, a, http.MethodPost, "/", nil, nil)
	}
	path := "/"
	if args.Replaces != "" {
		path += "?" + url.Values{"replaces": {args.Replaces}}.Encode()
	}
	return plugin.Invoke(ctx, s.install, a, http.MethodPost, path, map[string]string{"id": strconv.FormatInt(args.Version, 10)}, nil)
}

// mediaPrompt is what a Civitai image or video was made from, which the screen sends with a bookmark
// so Taste learns from it, or "" when Civitai doesn't say.
func (s *service) mediaPrompt(ctx context.Context, a store.Account, id int64) string {
	levels, _ := ratingLevels("", a)
	items, err := s.readMedia(ctx, url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}, levels)
	if err != nil {
		return ""
	}
	for _, record := range items.Items {
		if record.ID == id && record.Generation != nil {
			return record.Generation.Prompt
		}
	}
	return ""
}
