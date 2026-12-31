package gallery

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/tools"
	"github.com/maxexcloo/studio/internal/wording"
)

func (s services) searchSchema() json.RawMessage {
	origins := []string{"composer"}
	originText := []string{"Studio's composer"}
	if s.On("chat") {
		origins = append(origins, "chat")
		originText = append(originText, "its chat")
	}
	if s.On("mcp") {
		origins = append(origins, "mcp")
		originText = append(originText, "an MCP client")
	}
	if s.On("dream") {
		origins = append(origins, "dream")
		originText = append(originText, "Dream")
	}
	if s.On("compare") {
		origins = append(origins, "compare")
		originText = append(originText, "Compare")
	}
	origins = append(origins, "upload", "share", "import")
	external := []string{"a URL"}
	if s.On("civitai") {
		origins = append(origins, "civitai")
		external = append(external, "Civitai")
	}
	if s.On("reddit") {
		origins = append(origins, "reddit")
		external = append(external, "Reddit")
	}
	joinList := func(items []string, conj string) string {
		if len(items) == 1 {
			return items[0]
		}
		return strings.Join(items[:len(items)-1], ", ") + " " + conj + " " + items[len(items)-1]
	}
	externalList := "files uploaded, shared, or imported from " + joinList(external, "or")
	originText = append(originText, externalList)
	importedDesc := "Only what the Imported view lists (" + externalList + "), narrowed by origins when given."
	uploadsDesc := "Only what the Uploads view lists (files uploaded, shared, or imported from a URL), narrowed by origins when given."
	comparison := ""
	if s.On("compare") {
		comparison = `"comparison":{"enum":["compared","standalone"],"description":"Only items in a comparison, or only those outside one."},` + "\n"
	}
	sorts, bestDesc := []string{"newest", "oldest", "liked", "shuffle"}, ""
	if s.Gallery.FindsSimilar() {
		sorts = append(sorts, "best")
		bestDesc = " best puts what looks most like the user's likes and least like their dislikes first, once they have rated enough."
	}
	var sizes []string
	for _, band := range listing.GallerySizes {
		sizes = append(sizes, band.ID)
	}
	discards := ""
	if s.On("dream") {
		discards = `"discards":{"type":"boolean","description":"Search what Dream's deck discarded instead of the gallery."},` + "\n"
	}
	return plugin.Schema(`
"query":{"type":"string","description":"Words in any order, matched whatever their endings to prompts, titles, notes, captions, tags and the names of models, LoRAs and characters. Best matches first: the words as given, then every word, then most of three or more words, marked close. sort orders each group. Describe it as a caption would, such as a rainy street at night."},
"kind":{"enum":["image","video","audio","video,audio"],"description":"Only images, videos or audio, or videos and audio together."},
"verdict":{"enum":["liked","disliked","unrated"],"description":"Only liked, only disliked or only unrated items; disliked items are left out otherwise."},
"models":{"type":"array","items":{"type":"string"},"description":"Only items from these models."},
"families":{"type":"array","items":{"type":"string"},"description":"Only items from these model families, as models lists them."},
"loras":{"type":"array","items":{"type":"string"},"description":"Only items made with any of these LoRAs."},
"tags":{"type":"array","items":{"type":"string"},"description":"Only items with any of these tags."},
"characters":{"type":"array","items":{"type":"string"},"description":"Only items showing any of these saved characters, by name."},
"sizes":{"type":"array","items":{`+plugin.Enum(sizes...)+`},"description":"Only items whose long edge is in these bands."},
"aspects":{"type":"array","items":{`+plugin.Enum(taste.Orientations...)+`},"description":"Only items of these shapes."},
"origins":{"type":"array","items":{`+plugin.Enum(origins...)+`},"description":"Only items from these origins: `+strings.Join(originText, ", ")+`. Imported items list only when asked for."},
"imported":{"type":"boolean","description":"`+importedDesc+`"},
"uploads":{"type":"boolean","description":"`+uploadsDesc+`"},
`+comparison+discards+`"originals":{"type":"boolean","description":"Only originals, not their edits and variations."},
"review":{"enum":["pending","reviewed","archived"],"description":"Only items in this review state; archived ones are left out otherwise."},
"viewed":{"type":"boolean","description":"Only viewed items, or only unviewed ones."},
"set":{"type":"integer","minimum":1,"description":"Only one result set."},
"collection":{"type":"string","description":"Only one collection, by name."},
"from":{"type":"string","description":"Made on or after YYYY-MM-DD, a day in the person's time zone."},
"until":{"type":"string","description":"Made on or before YYYY-MM-DD, that day included; the same day as from asks for that day alone."},
"days":{"type":"integer","minimum":1,"description":"Made in the last so many days; a saved view's range moves with the day."},
"min_seconds":{"type":"number","minimum":0,"description":"Only videos and audio longer than this."},
"max_seconds":{"type":"number","minimum":0,"description":"Only videos and audio up to this long."},
"sort":{`+plugin.Enum(sorts...)+`,"description":"Order; defaults to newest. liked puts liked items first; shuffle takes a seed.`+bestDesc+`"},
"seed":{"type":"string","description":"shuffle: repeat the same order with the same seed."},
"view":{"type":"string","description":"A saved gallery view's name; other filters add to it."},
"sets":{"type":"boolean","description":"List result sets instead of items."},
"similar":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":10,"description":"Rank items by how alike they look to these gallery items taken together, closest first; other filters still apply."},
"strictness":{"enum":["close","similar","loose"],"description":"similar: how alike; defaults to similar."},
"cursor":{"type":"string","description":"The nextCursor of the previous page, to read the next one."},
"limit":{"type":"integer","minimum":1,"maximum":50,"description":"How many to return; defaults to 12."}`, "")
}

type searchArgs struct {
	Query      string   `json:"query"`
	Kind       string   `json:"kind"`
	Verdict    string   `json:"verdict"`
	Models     []string `json:"models"`
	Families   []string `json:"families"`
	Review     string   `json:"review"`
	Viewed     *bool    `json:"viewed"`
	Set        int64    `json:"set"`
	Collection string   `json:"collection"`
	From       string   `json:"from"`
	Until      string   `json:"until"`
	Days       int      `json:"days"`
	MinSeconds *float64 `json:"min_seconds"`
	MaxSeconds *float64 `json:"max_seconds"`
	Sort       string   `json:"sort"`
	Seed       string   `json:"seed"`
	LoRAs      []string `json:"loras"`
	Tags       []string `json:"tags"`
	Characters []string `json:"characters"`
	Sizes      []string `json:"sizes"`
	Aspects    []string `json:"aspects"`
	Origins    []string `json:"origins"`
	Imported   bool     `json:"imported"`
	Uploads    bool     `json:"uploads"`
	Comparison string   `json:"comparison"`
	Originals  bool     `json:"originals"`
	Discards   bool     `json:"discards"`
	View       string   `json:"view"`
	Sets       bool     `json:"sets"`
	Similar    []int64  `json:"similar"`
	Strictness string   `json:"strictness"`
	Cursor     string   `json:"cursor"`
	Limit      int      `json:"limit"`
}

func (s services) search(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args searchArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Limit == 0 {
		args.Limit = 12
	}
	if args.Limit < 1 || args.Limit > 50 || len(args.Query) > 512 {
		return nil, tools.Invalid("keep the query under 512 bytes and the limit from 1 to 50")
	}
	views, err := s.Store.Listing.Views(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	collections, err := s.Store.Listing.Collections(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	search, err := s.named(ctx, a, args)
	if err != nil {
		return nil, err
	}
	actions := s.actions()
	filter, err := actions.Filter(search, views, collections)
	if err != nil {
		return nil, refusal(err)
	}
	if args.Discards && actions.Discarded != nil && (args.Sets || len(args.Similar) > 0) {
		return nil, tools.Invalid("search discards apart from sets and similar")
	}
	names := make([]string, 0, len(views))
	for _, view := range views {
		names = append(names, view.Name)
	}
	collectionNames := make([]string, 0, len(collections))
	for _, c := range collections {
		collectionNames = append(collectionNames, c.Name)
	}
	out := []any{}
	result := map[string]any{"items": out, "savedViews": names, "collections": collectionNames}
	if args.Sets {
		if !listing.ValidSetSort(filter.Sort) {
			filter.Sort = ""
		}
		if err := actions.Resolve(ctx, a.ID, &filter, args.Discards); err != nil {
			return nil, refusal(err)
		}
		sets, next, err := actions.Sets(ctx, a.ID, filter, args.Cursor, args.Limit)
		if err != nil {
			return nil, refusal(err)
		}
		if next != "" {
			result["nextCursor"] = next
		}
		result["items"] = sets
		return result, nil
	}
	listing, err := actions.Listing(ctx, a.ID, gallery.Query{Filter: filter, Discards: args.Discards, Similar: args.Similar, Strictness: args.Strictness})
	if err != nil {
		return nil, refusal(err)
	}
	if listing.Pending {
		result["note"] = "Studio hasn't read that item yet; try again shortly."
	}
	if listing.Empty {
		return result, nil
	}
	items, next, err := actions.Page(ctx, a.ID, listing.Filter, args.Cursor, args.Limit)
	if err != nil {
		return nil, refusal(err)
	}
	if next != "" {
		result["nextCursor"] = next
	}
	if result["total"], err = s.Store.Listing.CountGallery(ctx, a.ID, listing.Filter); err != nil {
		return nil, err
	}
	for _, m := range items {
		out = append(out, brief(m))
	}
	result["items"] = out
	return result, nil
}

// named is the search its arguments describe, with verdicts and characters as the gallery stores them.
func (s services) named(ctx context.Context, a accounts.Account, args searchArgs) (gallery.Search, error) {
	search := gallery.Search{View: args.View, Collection: args.Collection, From: args.From, Until: args.Until, Zone: s.Zone(ctx),
		Filter: listing.GalleryFilter{Search: args.Query, Kind: args.Kind, Review: args.Review, Viewed: args.Viewed, Set: max(args.Set, 0),
			Models: args.Models, Families: args.Families, LoRAs: args.LoRAs, Tags: args.Tags, Sizes: args.Sizes, Aspects: args.Aspects, Origins: args.Origins,
			Sort: args.Sort, Seed: args.Seed, Comparison: args.Comparison, Originals: args.Originals, Imported: args.Imported, Uploads: args.Uploads,
			Days: max(args.Days, 0), MinDuration: args.MinSeconds, MaxDuration: args.MaxSeconds}}
	filter := &search.Filter
	if args.Sort == "liked" {
		filter.Sort = "starred"
	}
	switch args.Verdict {
	case "":
	case "liked", "disliked", "unrated":
		filter.Verdict = verdicts[args.Verdict]
	default:
		return search, tools.Invalid("verdict is liked, disliked or unrated")
	}
	cast, err := tools.Cast(ctx, s.Services, a, args.Characters)
	if err != nil {
		return search, err
	}
	for _, id := range characters.CharacterIDs(cast) {
		filter.Characters = append(filter.Characters, strconv.FormatInt(id, 10))
	}
	return search, nil
}

// brief is an item as a search lists it, with its links: enough to tell it from the others and to
// see what made it. A page of whole items, each with its caption, tags and full prompt, fills a
// model's context.
func brief(m items.Media) map[string]any {
	media := map[string]any{"id": m.ID, "kind": m.Kind, "width": m.Width, "height": m.Height, "title": m.Title, "verdict": rating[m.Verdict],
		"prompt": wording.Truncate(m.Prompt, 240), "model": m.Model}
	if len(m.Settings.LoRAs) > 0 {
		media["settings"] = map[string]any{"loras": m.Settings.LoRAs}
	}
	if m.Duration > 0 {
		media["duration"] = m.Duration
	}
	if m.Discard != "" {
		media["discard"] = m.Discard
	}
	if m.Close {
		media["close"] = true
	}
	item := plugin.MediaLinks(m)
	item["media"] = media
	return item
}
