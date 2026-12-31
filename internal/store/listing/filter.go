package listing

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// GallerySorts are the gallery orders a filter may ask for; shuffle needs Seed, and best keeps its order for one.
var GallerySorts = []string{"", "newest", "oldest", "starred", "best", "shuffle"}

// Valid reports whether a filter names known values within their limits. The comparison filter
// needs the Compare plugin, so compare says whether it is enabled.
func (f GalleryFilter) Valid(compare bool) bool {
	short := func(v string) bool { return v != "" && len(v) <= 200 }
	size := func(id string) bool {
		return slices.ContainsFunc(GallerySizes, func(band GallerySize) bool {
			return band.ID == id
		})
	}
	return (f.Kind == "" || all(strings.Split(f.Kind, ","), func(v string) bool { return slices.Contains([]string{"image", "video", "audio"}, v) })) &&
		slices.Contains([]string{"", "star", "hide", "neutral", "any"}, f.Verdict) &&
		slices.Contains([]string{"", "pending", "reviewed", "archived", "any"}, f.Review) && len(f.Collection) <= 128 &&
		slices.Contains(GallerySorts, f.Sort) &&
		(f.From == nil || f.Until == nil || *f.From < *f.Until) && f.Days >= 0 && (f.MinDuration == nil || *f.MinDuration >= 0) && (f.MaxDuration == nil || *f.MaxDuration >= 0) && len(f.Search) <= 512 && len(f.OriginRef) <= 2048 && len(f.OriginRefPrefix) <= 64 && len(f.Seed) <= 64 &&
		len(f.Models)+len(f.Families)+len(f.LoRAs)+len(f.Tags)+len(f.Characters) <= 50 && all(f.Models, short) && all(f.Families, short) && all(f.LoRAs, short) && all(f.Tags, short) &&
		all(f.Characters, func(v string) bool { id, err := strconv.ParseInt(v, 10, 64); return err == nil && id > 0 }) &&
		all(f.Sizes, size) && all(f.Aspects, func(v string) bool { return GalleryAspects[v] != "" }) &&
		len(f.Origins) <= len(provenance.Origins) && all(f.Origins, func(v string) bool { return slices.Contains(provenance.Origins, v) }) &&
		(f.Comparison == "" || (f.Comparison == "compared" || f.Comparison == "standalone") && compare) &&
		(!f.Comparisons && f.ComparisonID == 0 || compare)
}

func all[T any](values []T, valid func(T) bool) bool {
	return !slices.ContainsFunc(values, func(v T) bool { return !valid(v) })
}

// Discard is why Dream set an item aside by itself: similar or glitch, and what a vision model found
// wrong with it, if anything.
type Discard struct{ Reason, Fault string }

type GalleryFilter struct {
	Review     string `json:"review,omitempty"`
	Viewed     *bool  `json:"viewed,omitempty"`
	Collection string `json:"collection,omitempty"`
	// Kind is image, video or audio, or several with commas between, as the Videos page asks for video,audio.
	Kind     string   `json:"kind,omitempty"`
	Models   []string `json:"models,omitempty"`
	Families []string `json:"families,omitempty"`
	// FamilyModels and FamilyPrefixes are resolved at runtime from Families before querying.
	FamilyModels   []string `json:"-"`
	FamilyPrefixes []string `json:"-"`
	LoRAs          []string `json:"loras,omitempty"`
	Tags           []string `json:"tags,omitempty"`
	// Characters are the IDs of saved characters, any of whom an item shows.
	Characters []string `json:"characters,omitempty"`
	Sizes      []string `json:"sizes,omitempty"`
	Aspects    []string `json:"aspects,omitempty"`
	Origins    []string `json:"origins,omitempty"`
	// Imported lists what the Imported view does, narrowed to Origins when it names some.
	Imported bool `json:"imported,omitempty"`
	// Uploads lists what the Uploads view does, narrowed to Origins when it names some.
	Uploads bool `json:"uploads,omitempty"`
	// OriginRef keeps one thread within the origins: a conversation, a project, a comparison or a URL.
	OriginRef string `json:"originRef,omitempty"`
	// OriginRefPrefix keeps the threads whose reference starts with it, such as every Iterate trail.
	OriginRefPrefix string `json:"originRefPrefix,omitempty"`
	// Comparison is compared or standalone; it needs the Compare plugin.
	Comparison string `json:"comparison,omitempty"`
	Originals  bool   `json:"originals,omitempty"`
	// Upscales lists each upscaled copy an item holds as an item of its own, at the time it was made.
	Upscales bool `json:"upscales,omitempty"`
	// Folded lists each run by its newest item alone, which carries the run's count as its Stack.
	Folded bool `json:"folded,omitempty"`
	// Chats lists each chat by its newest item alone, which carries the chat's count as its Stack.
	Chats bool `json:"chats,omitempty"`
	// Comparisons lists each comparison in use by its newest item alone, which carries the
	// comparison's count as its Stack; it needs the Compare plugin.
	Comparisons bool `json:"comparisons,omitempty"`
	// ComparisonID lists what that comparison's tile stands for; it needs the Compare plugin.
	ComparisonID int64 `json:"comparisonId,omitempty"`
	// Verdict is star, hide, neutral or any; hidden items list only when asked for, or chosen.
	Verdict string `json:"verdict,omitempty"`
	From    *int64 `json:"from,omitempty"`
	// Days keeps what the last so many days made, so a saved view's range moves with the day it is opened.
	Days  int    `json:"days,omitempty"`
	Until *int64 `json:"until,omitempty"`
	// MinDuration and MaxDuration keep durations over the first and up to the second, in seconds.
	MinDuration *float64 `json:"minDuration,omitempty"`
	MaxDuration *float64 `json:"maxDuration,omitempty"`
	Set         int64    `json:"set,omitempty"`
	Video       *bool    `json:"hasVideo,omitempty"`
	Search      string   `json:"q,omitempty"`
	Sort        string   `json:"sort,omitempty"`
	// Seed orders the shuffle sort.
	Seed string `json:"seed,omitempty"`
	// IDs keeps only these items, in this order, such as Similar's ranking.
	IDs []int64 `json:"-"`
	// Chosen says the caller asked for IDs by name: they list even hidden, disliked, archived or uploaded, as Chat's and Dream's results are.
	Chosen bool `json:"-"`
	// Discards says why Dream set aside those of IDs it did itself, for each to carry as its Discard and Fault.
	Discards map[int64]Discard `json:"-"`
	// Ranked lists a search's best matches first, each kind of match in Sort's order (search.go),
	// paged by place; Ranks says which searches it is for.
	Ranked bool `json:"-"`
	// found is what Search finds, once read.
	found *found
}

// Chronological reports whether the filter's pages continue by time rather than by place.
func (f GalleryFilter) Chronological() bool {
	return ChronologicalSort(f.Sort) && len(f.IDs) == 0 && !f.Ranked
}

// GallerySize is a long-edge band; its upper bound is inclusive.
type GallerySize struct {
	ID, Label string
	Min, Max  int
}

// GallerySizes are the bands the Size filter offers.
var GallerySizes = []GallerySize{{"up-to-1k", "Up to 1K", 0, 1024}, {"1k-1.5k", "1K–1.5K", 1025, 1536}, {"1.5k-2k", "1.5K–2K", 1537, 2048}, {"over-2k", "Over 2K", 2049, math.MaxInt32}}

// GalleryAspects compare width with height; within 3% of 1:1 is square.
var GalleryAspects = map[string]string{
	"landscape": "width*100 > height*103",
	"portrait":  "height*100 > width*103",
	"square":    "width > 0 AND height > 0 AND width*100 <= height*103 AND height*100 <= width*103",
}

// ChronologicalSort reports whether the sort pages by time, which the timeline and keyset cursors need.
func ChronologicalSort(sort string) bool { return sort == "" || sort == "newest" || sort == "oldest" }

// galleryWhere is the filter as SQL, reading first what its search finds.
func (s *Store) galleryWhere(ctx context.Context, account int64, filter *GalleryFilter) ([]string, []any, error) {
	if err := s.find(ctx, account, filter); err != nil {
		return nil, nil, err
	}
	where, args := filterWhere(account, *filter)
	return where, args, nil
}

func filterWhere(account int64, filter GalleryFilter) ([]string, []any) {
	// The gallery indexes match these terms as written.
	where := []string{"media.account_id = ?", "(deleted_at IS NOT NULL) = 0"}
	args := []any{account}
	switch {
	case filter.Chosen:
	case filter.Upscales:
		// A copy lists while the item that holds it does.
		where = append(where, `(hidden = 0 OR (action = 'upscale' AND EXISTS (SELECT 1 FROM media p
			WHERE p.id = media.parent_id AND p.hidden = 0 AND p.deleted_at IS NULL)))`)
	default:
		where = append(where, "hidden = 0")
	}
	add := func(clause string, values ...any) {
		where = append(where, clause)
		args = append(args, values...)
	}
	if len(filter.IDs) > 0 {
		ids, _ := json.Marshal(filter.IDs)
		add("media.id IN (SELECT value FROM json_each(?))", string(ids))
	}
	anyOf := func(values []string, clause func(string) string) {
		if len(values) == 0 {
			return
		}
		parts := make([]string, len(values))
		for i, value := range values {
			parts[i] = clause(value)
		}
		add("(" + strings.Join(parts, " OR ") + ")")
	}
	list := func(values []string) string {
		raw, _ := json.Marshal(values)
		args = append(args, string(raw))
		return "SELECT value FROM json_each(?)"
	}
	switch {
	case filter.Uploads && len(filter.Origins) > 0:
		where = append(where, provenance.UploadedSQL, "origin IN ("+list(filter.Origins)+")")
	case filter.Uploads:
		where = append(where, provenance.UploadedSQL)
	case filter.Imported && len(filter.Origins) > 0:
		where = append(where, provenance.ImportedSQL, "origin IN ("+list(filter.Origins)+")")
	case filter.Imported:
		where = append(where, provenance.ImportedSQL)
	case len(filter.Origins) > 0:
		where = append(where, "origin IN ("+list(filter.Origins)+")")
	// Imported items list only when asked for, or chosen, or in a set, a collection or a comparison.
	case !filter.Chosen && filter.Set == 0 && filter.Collection == "" && !filter.Comparisons && filter.ComparisonID == 0:
		where = append(where, "NOT "+provenance.ImportedSQL)
	}
	if filter.OriginRef != "" {
		// Naming the reference as set lets media_origin_ref, which indexes only set ones, find the thread.
		add("origin_ref=? AND origin_ref<>''", filter.OriginRef)
	}
	if filter.OriginRefPrefix != "" {
		// As a range, which media_origin_ref can seek, up to the last character there is.
		add("origin_ref >= ? AND origin_ref < ? AND origin_ref <> ''", filter.OriginRefPrefix, filter.OriginRefPrefix+string(utf8.MaxRune))
	}
	switch filter.Review {
	case "any":
	case "":
		if !filter.Chosen {
			add("review <> 'archived'")
		}
	default:
		add("review=?", filter.Review)
	}
	if filter.Viewed != nil {
		add("(viewed_at IS NOT NULL)=?", *filter.Viewed)
	}
	if filter.Collection != "" {
		add("EXISTS (SELECT 1 FROM gallery_collection_media cm WHERE cm.account_id=media.account_id AND cm.collection_id=? AND cm.media_id=media.id)", filter.Collection)
	}
	if kinds := strings.Split(filter.Kind, ","); len(kinds) > 1 {
		where = append(where, "kind IN ("+list(kinds)+")")
	} else if filter.Kind != "" {
		add("kind = ?", filter.Kind)
	}
	if len(filter.Models) > 0 {
		where = append(where, models.Resolved("model", "media.model")+" IN ("+list(filter.Models)+")")
	}
	if len(filter.Families) > 0 {
		model := models.Resolved("model", "media.model")
		var parts []string
		if len(filter.FamilyModels) > 0 {
			parts = append(parts, model+" IN ("+list(filter.FamilyModels)+")")
		}
		for _, prefix := range filter.FamilyPrefixes {
			parts = append(parts, model+" = ? OR "+model+" LIKE ?")
			args = append(args, prefix, prefix+"-%")
		}
		if len(parts) == 0 {
			where = append(where, "0")
		} else {
			where = append(where, "("+strings.Join(parts, " OR ")+")")
		}
	}
	if len(filter.Characters) > 0 {
		where = append(where, "media.id IN (SELECT media_id FROM shown_characters WHERE character_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)))")
		chosen, _ := json.Marshal(filter.Characters)
		args = append(args, string(chosen))
	}
	if len(filter.LoRAs) > 0 {
		where = append(where, "EXISTS (SELECT 1 FROM media_loras l WHERE l.media_id = media.id AND "+models.Resolved("lora", "l.name")+" IN ("+list(filter.LoRAs)+"))")
	}
	if len(filter.Tags) > 0 {
		where = append(where, "EXISTS (SELECT 1 FROM media_tags t WHERE t.media_id = media.id AND t.tag IN ("+list(filter.Tags)+"))")
	}
	anyOf(filter.Sizes, func(id string) string {
		for _, band := range GallerySizes {
			if band.ID == id {
				return fmt.Sprintf("(width > 0 AND height > 0 AND max(width, height) BETWEEN %d AND %d)", band.Min, band.Max)
			}
		}
		return "0"
	})
	anyOf(filter.Aspects, func(id string) string { return cmp.Or(GalleryAspects[id], "0") })
	if filter.Comparison != "" {
		// Few items are compared, so they are looked up from the comparisons; the rest are checked by item.
		if filter.Comparison == "standalone" {
			add("NOT " + items.Compared)
		} else {
			add("media.id IN (SELECT media_id FROM compared_media UNION ALL SELECT m.id FROM compared_media c JOIN media m ON m.job_id = c.job_id)")
		}
	}
	if filter.Originals {
		add("parent_id IS NULL")
	}
	if filter.Folded {
		// Its run's newest item of its kind; an item in no run stands for itself.
		add(`(media.set_id IS NULL OR NOT EXISTS (SELECT 1 FROM media n INDEXED BY media_set WHERE n.set_id = media.set_id
			AND (n.created_at, n.id) > (media.created_at, media.id) AND n.kind = media.kind AND ` + fmt.Sprintf(runMember, "n") + `))`)
	}
	if filter.Chats {
		// Its chat's newest item of its kind; Iterate's trails are no chats.
		add(`(media.origin = 'chat' AND media.origin_ref <> '' AND media.origin_ref NOT LIKE 'trail:%' AND NOT EXISTS (SELECT 1 FROM media n INDEXED BY media_origin_ref
			WHERE n.account_id = media.account_id AND n.origin_ref = media.origin_ref AND n.origin_ref <> '' AND n.origin = 'chat'
			AND (n.created_at, n.id) > (media.created_at, media.id) AND n.kind = media.kind AND ` + fmt.Sprintf(runMember, "n") + `))`)
	}
	if filter.Comparisons {
		// Its comparison's newest item of its kind.
		add("media.id IN (SELECT max(id) FROM (" + comparisonMembers + ") GROUP BY comparison, kind)")
	}
	if filter.ComparisonID > 0 {
		add("media.id IN (SELECT id FROM ("+comparisonMembers+") WHERE comparison = ?)", filter.ComparisonID)
	}
	switch filter.Verdict {
	case "any":
	case "":
		if !filter.Chosen {
			add("verdict <> 'hide'")
		}
	default:
		add("verdict = ?", filter.Verdict)
	}
	if filter.From != nil {
		add("created_at >= ?", *filter.From)
	}
	if filter.Days > 0 {
		add("created_at >= ?", time.Now().AddDate(0, 0, -filter.Days).UnixMilli())
	}
	if filter.Until != nil {
		add("created_at < ?", *filter.Until)
	}
	if filter.MinDuration != nil {
		add("duration > ?", *filter.MinDuration)
	}
	if filter.MaxDuration != nil {
		add("duration <= ?", *filter.MaxDuration)
	}
	if filter.Set != 0 {
		add("set_id = ?", filter.Set)
	}
	if filter.Video != nil {
		add(`(kind = 'video' OR (set_id IS NOT NULL AND EXISTS (
			SELECT 1 FROM media AS video WHERE video.set_id = media.set_id
			AND video.hidden = 0 AND video.kind = 'video' AND (video.deleted_at IS NOT NULL) = (media.deleted_at IS NOT NULL)
		))) = ?`, *filter.Video)
	}
	if filter.found != nil {
		add("media.id IN (SELECT value FROM json_each(?))", filter.found.within(tierPhrase, math.MaxUint8))
	}
	return where, args
}

// GalleryLength is a band of the Length filter: clips over Min seconds and up to Max, 0 for no bound.
type GalleryLength struct {
	ID  string  `json:"id"`
	Min float64 `json:"min"`
	Max float64 `json:"max"`
}

// GalleryLengths are the bands the Length filter offers, which the browser reads from types.gen.ts.
var GalleryLengths = []GalleryLength{{"short", 0, 6.5}, {"medium", 6.5, 11}, {"long", 11, 19}, {"extended", 19, 0}}

func (l GalleryLength) where() string {
	where := fmt.Sprintf("duration > %v", l.Min)
	if l.Max > 0 {
		where += fmt.Sprintf(" AND duration <= %v", l.Max)
	}
	return where
}
