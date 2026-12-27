package civitai

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// toolPage is the most models or media a tool lists at once.
const (
	toolPage     = 20
	maxLook      = 6
	maxLookBytes = 2 << 20
	lookTimeout  = 20 * time.Second
)

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"civitai": {Title: "Civitai", Call: s.readTool, InputSchema: plugin.Schema(`
"action":{"enum":["models","model","media","metadata","comments","base_models","liked","follows","pages","hidden","sync"],"description":"models searches models; model reads one with its versions; media lists images or videos; metadata reads how one was made; comments on a model or media; base_models names the base_model filters; liked lists the liked models, images and videos and their collections; follows the creators followed; pages the saved pages; hidden what the user hid; sync the link to the user's Civitai account."},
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
"cursor":{"type":"string","description":"The nextCursor of the previous page."},
"page":{"type":"integer","description":"models and media: the page, where no cursor is given."}`, `"action"`),
			Description: "Browse Civitai: search models and read one, list images and videos with their prompts and how one was made, read comments, and list what the user likes, their collections, followed creators and saved pages."},
		"civitai_save": {Title: "Like & Import From Civitai", Mutates: true, Call: s.saveTool, InputSchema: plugin.Schema(`
"action":{"enum":["like","unlike","create_list","rename_list","delete_list","follow","unfollow","save_page","delete_page","sync","import","hide","unhide"],"description":"like likes items, with a note, adding them to collection add and taking them out of from (both moves them; they stay liked); unlike takes them out of Liked and every collection; hide (Dislike) keeps an item (by id) or a creator (by username) out of the user's listings, and unhide brings it back; create_list, rename_list or delete_list, a collection (its items stay liked); follow or unfollow a creator; save_page saves or renames a listing; delete_page; sync the user's Civitai account now; import an image or video into the gallery with its prompt, by id, or several by ids, such as a model version's media."},
"kind":{"enum":["model","media","creator"],"description":"like and unlike: what the ids are, model or media; hide and unhide: what id or username names."},
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":200,"description":"like and unlike: the models or media; import: the images and videos."},
"note":{"type":"string","description":"like: replaces the items' note."},
"add":{"type":"integer","description":"like: the collection to add them to."},
"from":{"type":"integer","description":"like: the collection to take them out of."},
"list":{"type":"integer","description":"rename_list and delete_list: the collection."},
"name":{"type":"string","description":"create_list, rename_list and save_page: the name; hide: what the Hidden list calls it."},
"username":{"type":"string","description":"follow, unfollow, hide and unhide: the creator."},
"page":{"type":"string","description":"save_page and delete_page: the page's ID, letters, digits, - and _; a new one saves a new page."},
"path":{"type":"string","description":"save_page: the listing, /models, /images or /videos with its filters, such as /models?username=someone&types=lora."},
"id":{"type":"integer","description":"import: the image or video; hide and unhide: the model or media."}`, `"action"`),
			Description: "Like or hide Civitai models, images and videos and sort them into collections, hide creators, follow creators, save listings as pages, sync with the user's Civitai account, or import images and videos, a model's examples included, into the gallery with their prompts and settings."},
		"civitai_look": {Title: "Look at Civitai Media", ReturnsImages: true, Call: s.lookTool, InputSchema: plugin.Schema(`
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":6,"description":"Up to six Civitai media IDs to look at."},
"model":{"type":"integer","minimum":1,"description":"A Civitai model ID to inspect up to six of its top example media."},
"version":{"type":"integer","minimum":1,"description":"A Civitai model version ID to inspect up to six of its top example media."}`, ""),
			Description: "Look at up to six Civitai images or video previews (by media ids, or a model or version's top examples) alongside their prompts, models and LoRAs."},
		"civitai_install": {Title: "Install from Civitai", Admin: true, Mutates: true, Asks: asksInstall, Call: s.installTool, InputSchema: plugin.Schema(`
"action":{"enum":["install","check_updates","run","runs","cancel_run"],"description":"install a LoRA version into the Library; check_updates looks for newer versions of the Library's Civitai LoRAs; run installs the LoRAs a prompt needs and generates once they land; runs lists those waiting; cancel_run drops one."},
"version":{"type":"integer","description":"install: the model version, from civitai's model action."},
"replaces":{"type":"string","description":"install: the Library LoRA this version updates."},
"kind":{"enum":["image","video"],"description":"run: what to make, an image by default."},
"model":{"type":"string","description":"run: the Studio model, one that takes the LoRAs' base model."},
"prompt":{"type":"string","description":"run: the prompt."},
"loras":{"type":"array","maxItems":10,"items":{"type":"object","additionalProperties":false,"required":["version"],"properties":{"version":{"type":"integer"},"strength":{"type":"number"}}},"description":"run: the Civitai LoRA versions it takes, at strength 1 unless given."},
"media":{"type":"integer","description":"run: the Civitai image or video it recreates."},
"id":{"type":"integer","description":"cancel_run: the waiting run."}`, `"action"`),
			Description: "Install a Civitai LoRA version into the Library, generate with LoRAs as soon as they install, or check the Library's Civitai LoRAs for newer versions. Only when the user asks; never poll."},
	}
}

// asksInstall holds Civitai LoRA installs in Chat until the administrator allows them; the other
// actions run without waiting.
func asksInstall(raw json.RawMessage) bool {
	var args struct {
		Action string `json:"action"`
	}
	return json.Unmarshal(raw, &args) == nil && (args.Action == "install" || args.Action == "run")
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
func shortModel(m model, media int) toolModel {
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
	shared := filters{Limit: strconv.Itoa(toolPage), Page: strconv.Itoa(args.Page), Cursor: args.Cursor, Sort: args.Sort,
		Period: args.Period, Username: args.Username}
	if args.BaseModel != "" {
		shared.BaseModels = []string{args.BaseModel}
	}
	switch args.Action {
	case "models":
		shared.Tag = args.Tag
		in := modelFilters{filters: shared, Query: args.Query}
		if args.Kind != "" {
			in.Kinds = []string{args.Kind}
		}
		page, err := s.models(ctx, a, in)
		if err != nil {
			return nil, err
		}
		items := []toolModel{}
		for _, m := range page.Items {
			items = append(items, shortModel(m, 4))
		}
		return map[string]any{"items": items, "hasNext": page.HasNext, "nextCursor": page.Next}, nil
	case "model":
		m, err := s.detail(ctx, a, modelRef{args.ID})
		if err != nil {
			return nil, err
		}
		return shortModel(m, math.MaxInt), nil
	case "media":
		in := mediaFilters{filters: shared, Kind: args.Kind}
		if args.Model > 0 {
			in.ModelID = strconv.FormatInt(args.Model, 10)
		}
		if args.Version > 0 {
			in.VersionID = strconv.FormatInt(args.Version, 10)
		}
		page, err := s.browse(ctx, a, in)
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
		return s.metadata(ctx, a, mediaRef{args.ID})
	case "comments":
		page, err := s.comments(ctx, a, commentFilters{args.Kind, strconv.FormatInt(args.ID, 10), args.Cursor})
		if err != nil {
			return nil, err
		}
		for i := range page.Items {
			page.Items[i].Body = radiance.Truncate(page.Items[i].Body, 500)
		}
		return page, nil
	case "base_models":
		return s.enums(ctx, a, plugin.None{})
	case "liked":
		return s.bookmarks(ctx, a, plugin.None{})
	case "follows":
		return s.listFollows(ctx, a, plugin.None{})
	case "pages":
		return s.listPages(ctx, a, plugin.None{})
	case "hidden":
		return s.hiding.Listing(ctx, a, plugin.None{})
	case "sync":
		return s.sync(ctx, a, plugin.None{})
	}
	return nil, plugin.Choose([]string{"models", "model", "media", "metadata", "comments", "base_models", "liked", "follows", "pages", "hidden", "sync"})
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
	list, creator, page := listRef{args.List}, creatorRef{args.Username}, pageRef{args.Page}
	switch args.Action {
	case "like", "unlike":
		if len(args.IDs) == 0 || len(args.IDs) > maxIDs {
			return nil, plugin.ToolError{Message: "Choose 1 to 200 models or media in ids"}
		}
		var prompts map[int64]string
		if args.Action == "like" && args.Kind == "media" {
			prompts = s.mediaPrompts(ctx, a, args.IDs)
		}
		items := make([]bookmarkEdit, len(args.IDs))
		for i, id := range args.IDs {
			items[i] = bookmarkEdit{Kind: args.Kind, ID: id, Note: args.Note, Prompt: prompts[id]}
		}
		if _, err := s.changeBookmarks(ctx, a, bookmarkChange{items, args.Action == "unlike", args.Add, args.From}); err != nil {
			return nil, err
		}
		return s.bookmarks(ctx, a, plugin.None{})
	case "create_list":
		return s.createList(ctx, a, listForm{args.Name})
	case "rename_list":
		return s.renameList(ctx, a, listRename{list, listForm{args.Name}})
	case "delete_list":
		return s.deleteList(ctx, a, list)
	case "follow":
		return s.follow(ctx, a, creator)
	case "unfollow":
		return s.unfollow(ctx, a, creator)
	case "save_page":
		return s.savePage(ctx, a, pageForm{page, args.Name, args.Path})
	case "delete_page":
		return s.deletePage(ctx, a, page)
	case "sync":
		return s.syncNow(ctx, a, plugin.None{})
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
		if len(args.IDs) > maxIDs {
			return nil, plugin.ToolError{Message: "Import at most 200 images or videos at a time"}
		}
		if len(args.IDs) > 0 {
			return s.importSeveral(ctx, a, args.IDs), nil
		}
		return s.importMedia(ctx, a, mediaRef{args.ID})
	}
	return nil, plugin.Choose([]string{"like", "unlike", "create_list", "rename_list", "delete_list", "follow", "unfollow", "hide", "unhide",
		"save_page", "delete_page", "sync", "import"})
}

// imported is what became of one image or video a tool imports among several.
type imported struct {
	ID int64 `json:"id"`
	// MediaID is the gallery item, 0 when Error says why there is none.
	MediaID int64  `json:"mediaId,omitempty"`
	Error   string `json:"error,omitempty"`
}

// importSeveral imports images and videos three at a time, as the screen does, so one that fails
// doesn't stop the rest.
func (s *service) importSeveral(ctx context.Context, a store.Account, ids []int64) []imported {
	out := make([]imported, len(ids))
	var imports sync.WaitGroup
	places := make(chan struct{}, 3)
	for i, id := range ids {
		imports.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			out[i].ID = id
			saved, err := s.importMedia(ctx, a, mediaRef{id})
			if err != nil {
				out[i].Error = "Couldn't import"
				if refused, ok := errors.AsType[plugin.ToolError](err); ok {
					out[i].Error = refused.Message
				}
				return
			}
			out[i].MediaID = saved.ID
		})
	}
	imports.Wait()
	return out
}

func (s *service) installTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string `json:"action"`
		Version  int64  `json:"version"`
		Replaces string `json:"replaces"`
		Kind     string `json:"kind"`
		Model    string `json:"model"`
		Prompt   string `json:"prompt"`
		Media    int64  `json:"media"`
		ID       int64  `json:"id"`
		Loras    []struct {
			Version  int64    `json:"version"`
			Strength *float64 `json:"strength"`
		} `json:"loras"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	actions := []string{"install", "check_updates", "run", "runs", "cancel_run"}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.Choose(actions)
	}
	switch args.Action {
	case "check_updates":
		return s.checkNow(ctx, a, plugin.None{})
	case "runs":
		return s.runs(ctx, a, plugin.None{})
	case "cancel_run":
		return s.cancelRun(ctx, a, runRef{args.ID})
	case "run":
		form := runForm{Media: args.Media, Kind: cmp.Or(args.Kind, "image"), Model: args.Model, Request: store.JobInput{Prompt: args.Prompt}}
		for _, lora := range args.Loras {
			strength := 1.0
			if lora.Strength != nil {
				strength = *lora.Strength
			}
			form.Loras = append(form.Loras, runLora{Version: lora.Version, Strength: strength})
		}
		return s.runWhenReady(ctx, a, form)
	}
	return s.install(ctx, a, installation{Version: args.Version, Replaces: args.Replaces})
}

// mediaPrompts fetches what Civitai images or videos were made from in batches via getByIDs.
func (s *service) mediaPrompts(ctx context.Context, a store.Account, ids []int64) map[int64]string {
	out := map[int64]string{}
	if len(ids) == 0 {
		return out
	}
	rawIDs := make([]string, len(ids))
	for i, id := range ids {
		rawIDs[i] = strconv.FormatInt(id, 10)
	}
	levels, _ := ratingLevels("", a)
	records, err := s.getByIDs(ctx, "/images", mediaQuery(url.Values{}, levels), rawIDs)
	if err != nil {
		return out
	}
	for _, record := range s.readItems(records, "", levels) {
		if record.Generation != nil && record.Generation.Prompt != "" {
			out[record.ID] = record.Generation.Prompt
		}
	}
	return out
}

// mediaPrompt is what a Civitai image or video was made from, which the screen sends with a bookmark
// so Taste learns from it, or "" when Civitai doesn't say.
func (s *service) mediaPrompt(ctx context.Context, a store.Account, id int64) string {
	return s.mediaPrompts(ctx, a, []int64{id})[id]
}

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

func (s *service) lookTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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
	var items []item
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
		if len(ids) > maxLook {
			return nil, plugin.ToolError{Message: "Choose one to six Civitai media IDs"}
		}
		page, err := s.browse(ctx, a, mediaFilters{filters: filters{IDs: rawIDs}})
		if err != nil {
			return nil, err
		}
		byID := make(map[int64]item, len(page.Items))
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
		page, err := s.browse(ctx, a, mediaFilters{filters: filters{Limit: strconv.Itoa(maxLook)}, ModelID: strconv.FormatInt(args.Model, 10)})
		if err != nil {
			return nil, err
		}
		items = page.Items[:min(len(page.Items), maxLook)]
		if len(items) == 0 {
			m, err := s.detail(ctx, a, modelRef{args.Model})
			if err != nil {
				return nil, err
			}
			creator := ""
			if m.Creator != nil {
				creator = m.Creator.Username
			}
			for _, v := range m.Versions {
				items = appendVersionImages(items, v.Images, creator, v.BaseModel, maxLook)
				if len(items) >= maxLook {
					break
				}
			}
		}
		if len(items) == 0 {
			return nil, plugin.ToolError{Message: "No Civitai media found for that model"}
		}
	case args.Version > 0:
		page, err := s.browse(ctx, a, mediaFilters{filters: filters{Limit: strconv.Itoa(maxLook)}, VersionID: strconv.FormatInt(args.Version, 10)})
		if err != nil {
			return nil, err
		}
		items = page.Items[:min(len(page.Items), maxLook)]
		if len(items) == 0 {
			v, err := s.loadVersion(ctx, a, args.Version)
			if err != nil {
				return nil, err
			}
			levels, _ := ratingLevels("", a)
			allowed := slices.DeleteFunc(slices.Clone(v.Images), func(img versionImage) bool {
				return levelBits(strings.Trim(string(img.NSFWLevel), `"`))&levels == 0
			})
			for k := range allowed {
				if allowed[k].ID == 0 {
					allowed[k].ID = imageID(allowed[k].URL)
				}
			}
			items = appendVersionImages(items, allowed, "", v.BaseModel, maxLook)
		}
		if len(items) == 0 {
			return nil, plugin.ToolError{Message: "No Civitai media found for that version"}
		}
	}

	records := make([]lookMedia, len(items))
	thumbs := make([][]byte, len(items))
	var wg sync.WaitGroup
	places := make(chan struct{}, 3)
	for i, each := range items {
		wg.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			shown := lookMedia{ID: each.ID, Kind: each.Kind, Username: each.Username, BaseModel: each.BaseModel, Link: each.Source, MediaID: each.MediaID}
			if each.Generation != nil {
				shown.Prompt = radiance.Truncate(each.Generation.Prompt, 500)
				shown.Model = each.Generation.Model
				if len(each.Generation.Resources) > 0 {
					for _, r := range s.named(ctx, each.Generation.Resources) {
						if isLora(r.Type) {
							shown.LoRAs = append(shown.LoRAs, lookResource{VersionID: r.VersionID, Name: r.Name, BaseModel: r.BaseModel, Weight: r.Weight})
						} else if shown.Model == "" && (strings.EqualFold(r.Type, "checkpoint") || strings.EqualFold(r.Type, "model")) && r.Name != "" {
							shown.Model = r.Name
							shown.BaseModel = cmp.Or(shown.BaseModel, r.BaseModel)
						}
					}
				}
			}
			data, err := s.lookThumb(ctx, each.URL)
			switch {
			case errors.Is(err, media.ErrLargeThumbnail):
				shown.Image = "too large to show"
			case err != nil:
				shown.Image = "unavailable"
			default:
				thumbs[i] = data
			}
			records[i] = shown
		})
	}
	wg.Wait()

	images := make([]plugin.Image, 0, len(items))
	for _, data := range thumbs {
		if len(data) > 0 {
			images = append(images, plugin.Image{MIME: "image/webp", Data: data})
		}
	}
	return plugin.Images{Value: map[string]any{"items": records}, Images: images}, nil
}

func appendVersionImages(items []item, images []versionImage, creator, baseModel string, limit int) []item {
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
		items = append(items, item{ID: img.ID, URL: link.String(), Kind: kind, Username: creator, BaseModel: baseModel, Source: source})
	}
	return items
}

// lookThumb fetches a safe resized WebP preview for a Civitai picture or video within a bounded
// timeout and byte limit.
func (s *service) lookThumb(ctx context.Context, src string) ([]byte, error) {
	fetchCtx, cancel := context.WithTimeout(ctx, lookTimeout)
	defer cancel()
	fetch := func(ctx context.Context) (io.ReadCloser, error) {
		return s.fetchPicture(ctx, src)
	}
	if strings.HasPrefix(src, imageHost) {
		fetch = s.fetchRendition(src)
	}
	return s.Media.RemoteThumbData(fetchCtx, src, fetch, maxLookBytes)
}
