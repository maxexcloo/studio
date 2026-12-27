package store

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type GalleryFilter struct {
	Review     string   `json:"review,omitempty"`
	Viewed     *bool    `json:"viewed,omitempty"`
	Collection string   `json:"collection,omitempty"`
	Kind       string   `json:"kind,omitempty"`
	Models     []string `json:"models,omitempty"`
	Families   []string `json:"families,omitempty"`
	// FamilyModels and FamilyPrefixes are resolved at runtime from Families before querying.
	FamilyModels   []string `json:"-"`
	FamilyPrefixes []string `json:"-"`
	LoRAs          []string `json:"loras,omitempty"`
	Tags           []string `json:"tags,omitempty"`
	Sizes          []string `json:"sizes,omitempty"`
	Aspects        []string `json:"aspects,omitempty"`
	Origins        []string `json:"origins,omitempty"`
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

// GalleryPosition continues a page: by time and ID for chronological sorts, otherwise by offset.
type GalleryPosition struct {
	Time   int64
	ID     int64
	Offset int
}

// ParseGalleryCursor reads a page's cursor: an offset, or time.id for chronological sorts.
func ParseGalleryCursor(raw string, chronological bool) (*GalleryPosition, bool) {
	if raw == "" {
		return nil, true
	}
	if !chronological {
		n, err := strconv.Atoi(raw)
		return &GalleryPosition{Offset: n}, err == nil && n > 0
	}
	created, id, ok := strings.Cut(raw, ".")
	date, e1 := strconv.ParseInt(created, 10, 64)
	n, e2 := strconv.ParseInt(id, 10, 64)
	return &GalleryPosition{Time: date, ID: n}, ok && e1 == nil && e2 == nil && n > 0
}

// NextGalleryCursor continues after a page of limit items read from cursor.
func NextGalleryCursor(last Media, cursor *GalleryPosition, limit int, chronological bool) string {
	if chronological {
		return strconv.FormatInt(last.CreatedAt, 10) + "." + strconv.FormatInt(last.ID, 10)
	}
	offset := 0
	if cursor != nil {
		offset = cursor.Offset
	}
	return strconv.Itoa(offset + limit)
}

// runMember keeps an item of alias's run that the gallery lists by default.
const runMember = `%[1]s.hidden = 0 AND %[1]s.deleted_at IS NULL AND %[1]s.verdict <> 'hide' AND %[1]s.review <> 'archived'`

func (s *Store) Gallery(ctx context.Context, account int64, filter GalleryFilter, cursor *GalleryPosition, limit int) ([]Media, error) {
	items, err := s.gallery(ctx, account, filter, cursor, limit)
	if err != nil || !filter.Folded && !filter.Chats && !filter.Comparisons {
		return items, err
	}
	if filter.Comparisons {
		return items, s.comparisonStacks(ctx, items)
	}
	if filter.Chats {
		return items, s.chatStacks(ctx, account, items)
	}
	sets := make([]int64, 0, len(items))
	for _, m := range items {
		if m.SetID != nil {
			sets = append(sets, *m.SetID)
		}
	}
	raw, _ := json.Marshal(sets)
	rows, err := s.read.QueryContext(ctx, `SELECT n.set_id, n.kind, count(*) FROM media n INDEXED BY media_set
		WHERE n.set_id IN (SELECT value FROM json_each(?)) AND `+fmt.Sprintf(runMember, "n")+` GROUP BY 1, 2`, string(raw))
	if err != nil {
		return nil, err
	}
	type run struct {
		set  int64
		kind string
	}
	counts := map[run]int{}
	defer rows.Close()
	for rows.Next() {
		var r run
		var n int
		if err := rows.Scan(&r.set, &r.kind, &n); err != nil {
			return nil, err
		}
		counts[r] = n
	}
	for i, m := range items {
		if m.SetID != nil {
			items[i].Stack = counts[run{*m.SetID, m.Kind}]
		}
	}
	return items, rows.Err()
}

// chatStacks counts, onto each item, the items of its kind its chat made.
func (s *Store) chatStacks(ctx context.Context, account int64, items []Media) error {
	chats := make([]string, len(items))
	for i, m := range items {
		chats[i] = m.OriginRef
	}
	raw, _ := json.Marshal(chats)
	rows, err := s.read.QueryContext(ctx, `SELECT n.origin_ref, n.kind, count(*) FROM media n INDEXED BY media_origin_ref
		WHERE n.account_id = ? AND n.origin_ref IN (SELECT value FROM json_each(?)) AND n.origin_ref <> '' AND n.origin = 'chat' AND `+fmt.Sprintf(runMember, "n")+` GROUP BY 1, 2`, account, string(raw))
	if err != nil {
		return err
	}
	defer rows.Close()
	counts := map[[2]string]int{}
	for rows.Next() {
		var chat, kind string
		var n int
		if err := rows.Scan(&chat, &kind, &n); err != nil {
			return err
		}
		counts[[2]string{chat, kind}] = n
	}
	for i, m := range items {
		items[i].Stack = counts[[2]string{m.OriginRef, m.Kind}]
	}
	return rows.Err()
}

// comparisonMembers lists, by comparison and kind, the items of the comparisons in use that the
// gallery lists by default; an item in several belongs to the newest, as its ComparisonID says.
// CROSS JOIN keeps to looking each compared item up, as few are, over reading the gallery for each.
var comparisonMembers = `SELECT max(c.comparison_id) AS comparison, n.kind AS kind, n.id AS id
	FROM (SELECT comparison_id, media_id FROM compared_media WHERE NOT archived
		UNION ALL SELECT v.comparison_id, m.id FROM compared_media v JOIN media m ON m.job_id = v.job_id WHERE NOT v.archived) c
	CROSS JOIN media n ON n.id = c.media_id WHERE ` + fmt.Sprintf(runMember, "n") + ` GROUP BY n.id`

// comparisonStacks sets, onto each item, the comparison it stands for and how many items of its
// kind that holds.
func (s *Store) comparisonStacks(ctx context.Context, items []Media) error {
	ids := make([]int64, len(items))
	at := make(map[int64]int, len(items))
	for i, m := range items {
		ids[i], at[m.ID] = m.ID, i
	}
	raw, _ := json.Marshal(ids)
	rows, err := s.read.QueryContext(ctx, `WITH members AS (`+comparisonMembers+`)
		SELECT l.id, l.comparison, (SELECT count(*) FROM members n WHERE n.comparison = l.comparison AND n.kind = l.kind)
		FROM members l WHERE l.id IN (SELECT value FROM json_each(?))`, string(raw))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, comparison int64
		var n int
		if err := rows.Scan(&id, &comparison, &n); err != nil {
			return err
		}
		items[at[id]].ComparisonID, items[at[id]].Stack = &comparison, n
	}
	return rows.Err()
}

func (s *Store) gallery(ctx context.Context, account int64, filter GalleryFilter, cursor *GalleryPosition, limit int) ([]Media, error) {
	where, args := galleryWhere(account, filter)
	clause := strings.Join(where, " AND ")
	offset := 0
	if cursor != nil {
		offset = cursor.Offset
	}
	switch {
	case len(filter.IDs) > 0:
		ids, _ := json.Marshal(filter.IDs)
		return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media JOIN json_each(?) rank ON rank.value = media.id WHERE "+clause+
			" ORDER BY rank.key LIMIT ? OFFSET ?", append(append([]any{string(ids)}, args...), limit, offset)...)
	case filter.Sort == "starred":
		return s.galleryPage(ctx, clause, args, "verdict = 'star' DESC, created_at DESC, id DESC", nil, limit, offset)
	case filter.Sort == "best", filter.Sort == "shuffle":
		read := s.shuffleOrder
		if filter.Sort == "best" {
			read = s.bestOrder
		}
		order, err := read(ctx, account, filter, clause, args)
		if err != nil || offset >= len(order) {
			return []Media{}, err
		}
		page := filter
		page.IDs, page.Sort = order[offset:min(len(order), offset+limit)], ""
		items, err := s.gallery(ctx, account, page, nil, limit)
		if err != nil || len(items) == len(page.IDs) {
			return items, err
		}
		// What left the gallery since leaves the order too, so a page is short only at the end.
		listed := map[int64]bool{}
		for _, m := range items {
			listed[m.ID] = true
		}
		gone := map[int64]bool{}
		for _, id := range page.IDs {
			gone[id] = !listed[id]
		}
		s.shuffles.put(shuffleKey(account, filter), slices.DeleteFunc(slices.Clone(order), func(id int64) bool { return gone[id] }))
		return s.gallery(ctx, account, filter, cursor, limit)
	}
	direction, comparison := " DESC", "<"
	if filter.Sort == "oldest" {
		direction, comparison = " ASC", ">"
	}
	if cursor != nil && cursor.ID > 0 {
		clause += " AND (created_at, id) " + comparison + " (?, ?)"
		args = append(args, cursor.Time, cursor.ID)
	}
	return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media WHERE "+clause+
		" ORDER BY created_at"+direction+", id"+direction+" LIMIT ?", append(args, limit)...)
}

// galleryPage reads one page of a sort that can't page by time. It orders and pages the IDs
// alone, then reads the page's columns, so the sort never carries every row's columns.
func (s *Store) galleryPage(ctx context.Context, clause string, args []any, order string, orderArgs []any, limit, offset int) ([]Media, error) {
	args = append(append(append(args, orderArgs...), limit, offset), orderArgs...)
	return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media WHERE id IN (SELECT id FROM media WHERE "+clause+
		" ORDER BY "+order+" LIMIT ? OFFSET ?) ORDER BY "+order, args...)
}

// GalleryIDs lists every item the filter matches, in no order, such as for selecting them all.
func (s *Store) GalleryIDs(ctx context.Context, account int64, filter GalleryFilter) ([]int64, error) {
	where, args := galleryWhere(account, filter)
	if len(filter.IDs) > 0 {
		ids, _ := json.Marshal(filter.IDs)
		where = append(where, "id IN (SELECT value FROM json_each(?))")
		args = append(args, string(ids))
	}
	rows, err := s.read.QueryContext(ctx, "SELECT id FROM media WHERE "+strings.Join(where, " AND "), args...)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}

// shuffled permutes IDs by an affine map modulo a prime above 2^32, its multiplier and offset
// drawn from the seed, so each seed gives a different order.
const shuffled = "((id * ? + ?) % 4294967311)"

func shuffle(seed string) (int64, int64) {
	sum := sha256.Sum256([]byte(seed))
	return 1 + int64(binary.BigEndian.Uint32(sum[:4]))%4294967310, int64(binary.BigEndian.Uint32(sum[4:8]))
}

// shuffleOrder takes one member of each set at a time, then alternates lanes of origin, model
// and 90-day age. Ordering the whole filtered gallery costs a window pass, so each seed's order
// is kept (a few recent ones per Store) and pages slice it: a page reflects the gallery as it was
// when the seed was first read, so new items wait for a new seed and removed ones leave the order
// as a page finds them gone.
func (s *Store) shuffleOrder(ctx context.Context, account int64, filter GalleryFilter, clause string, args []any) ([]int64, error) {
	key := shuffleKey(account, filter)
	if order, ok := s.shuffles.get(key); ok {
		return order, nil
	}
	a, b := shuffle(filter.Seed)
	rows, err := s.read.QueryContext(ctx, `WITH picked AS (
			SELECT id, set_id, origin, model, created_at, `+shuffled+` AS shuffle FROM media WHERE `+clause+`
		), deep AS (
			SELECT *, row_number() OVER (PARTITION BY coalesce(set_id, -id) ORDER BY shuffle) AS depth FROM picked
		), laned AS (
			SELECT *, row_number() OVER (PARTITION BY depth, origin, model, created_at / 7776000000 ORDER BY shuffle) AS position,
				min(shuffle) OVER (PARTITION BY origin, model, created_at / 7776000000) AS lane FROM deep
		) SELECT id FROM laned ORDER BY depth, position, lane, id`, append([]any{a, b}, args...)...)
	if err != nil {
		return nil, err
	}
	order, err := Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
	if err != nil {
		return nil, err
	}
	s.shuffles.put(key, order)
	return order, nil
}

// bestOrder is the best sort's order. With a seed it is kept as a shuffle's is, so rating an item
// doesn't move the rest.
func (s *Store) bestOrder(ctx context.Context, account int64, filter GalleryFilter, clause string, args []any) ([]int64, error) {
	key := shuffleKey(account, filter)
	if filter.Seed != "" {
		if order, ok := s.shuffles.get(key); ok {
			return order, nil
		}
	}
	rows, err := s.read.QueryContext(ctx, "SELECT id FROM media WHERE "+clause+" ORDER BY created_at DESC, id DESC", args...)
	if err != nil {
		return nil, err
	}
	order, err := Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
	if err == nil && s.RankBest != nil {
		order, err = s.RankBest(ctx, account, order)
	}
	if err != nil {
		return nil, err
	}
	if filter.Seed != "" {
		s.shuffles.put(key, order)
	}
	return order, nil
}

func shuffleKey(account int64, filter GalleryFilter) string {
	key, _ := json.Marshal(struct {
		Account        int64
		Filter         GalleryFilter
		FamilyModels   []string
		FamilyPrefixes []string
	}{account, filter, filter.FamilyModels, filter.FamilyPrefixes})
	return string(key)
}

func galleryWhere(account int64, filter GalleryFilter) ([]string, []any) {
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
		where = append(where, uploaded, "origin IN ("+list(filter.Origins)+")")
	case filter.Uploads:
		where = append(where, uploaded)
	case filter.Imported && len(filter.Origins) > 0:
		where = append(where, imported, "origin IN ("+list(filter.Origins)+")")
	case filter.Imported:
		where = append(where, imported)
	case len(filter.Origins) > 0:
		where = append(where, "origin IN ("+list(filter.Origins)+")")
	// Imported items list only when asked for, or chosen, or in a set, a collection or a comparison.
	case !filter.Chosen && filter.Set == 0 && filter.Collection == "" && !filter.Comparisons && filter.ComparisonID == 0:
		where = append(where, "NOT "+imported)
	}
	if filter.OriginRef != "" {
		// Naming the reference as set lets media_origin_ref, which indexes only set ones, find the thread.
		add("origin_ref=? AND origin_ref<>''", filter.OriginRef)
	}
	if filter.OriginRefPrefix != "" {
		add("substr(origin_ref, 1, ?)=?", len(filter.OriginRefPrefix), filter.OriginRefPrefix)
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
	if filter.Kind != "" {
		add("kind = ?", filter.Kind)
	}
	if len(filter.Models) > 0 {
		where = append(where, resolved("model", "media.model")+" IN ("+list(filter.Models)+")")
	}
	if len(filter.Families) > 0 {
		model := resolved("model", "media.model")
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
	if len(filter.LoRAs) > 0 {
		where = append(where, "EXISTS (SELECT 1 FROM media_loras l WHERE l.media_id = media.id AND "+resolved("lora", "l.name")+" IN ("+list(filter.LoRAs)+"))")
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
			add("NOT " + compared)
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
	if words := strings.Fields(filter.Search); len(words) > 0 {
		// The index leaves out most symbols, such as & and —, so beside words one counts only if it holds it.
		symbols := []string{}
		for _, word := range words {
			if !strings.ContainsFunc(word, wordRune) {
				symbols = append(symbols, word)
			}
		}
		if len(symbols) == len(words) {
			symbols = nil
		} else {
			words = slices.DeleteFunc(words, func(word string) bool { return !strings.ContainsFunc(word, wordRune) })
		}
		terms, values := make([]string, len(words)), []any{}
		for i, word := range words {
			// Each word matches as the start of one, so a search finds as it is typed.
			exact := `"` + strings.ReplaceAll(word, `"`, `""`) + `"*`
			typos := allowedTypos(word)
			if typos == 0 {
				terms[i], values = "?", append(values, exact)
				continue
			}
			// A word that starts none in the index is taken as misspelt, and matches the words it
			// is within its typos of.
			lower, n := strings.ToLower(word), utf8.RuneCountInString(word)
			terms[i] = `CASE WHEN EXISTS (SELECT 1 FROM media_search_vocab WHERE term >= ? AND term < ?) THEN ?
				ELSE coalesce((SELECT '(' || group_concat('"' || term || '"', ' OR ') || ')' FROM media_search_vocab
					WHERE length(term) BETWEEN ? AND ? AND typo(?, term)), ?) END`
			values = append(values, lower, lower+"\U0010FFFF", exact, n-typos, n+typos, lower, exact)
		}
		match := strings.Join(terms, " || ' AND ' || ")
		for _, symbol := range symbols {
			match += ` || CASE WHEN EXISTS (SELECT 1 FROM media_search_vocab WHERE term >= ? AND term < ?) THEN ? ELSE '' END`
			values = append(values, symbol, symbol+"\U0010FFFF", ` AND "`+strings.ReplaceAll(symbol, `"`, `""`)+`"*`)
		}
		add("media.id IN (SELECT rowid FROM media_search WHERE media_search MATCH "+match+")", values...)
	}

	return where, args
}

// CountGallery counts the items a filter keeps.
func (s *Store) CountGallery(ctx context.Context, account int64, filter GalleryFilter) (int, error) {
	where, args := galleryWhere(account, filter)
	var n int
	err := s.read.QueryRowContext(ctx, "SELECT count(*) FROM media WHERE "+strings.Join(where, " AND "), args...).Scan(&n)
	return n, err
}

func (s *Store) Versions(ctx context.Context, account, item int64) ([]Media, error) {
	return s.galleryRows(ctx, `
		WITH RECURSIVE parents(id,parent_id) AS (
			SELECT id,parent_id FROM media WHERE id = ? AND account_id = ?
			UNION
			SELECT m.id,m.parent_id FROM media m JOIN parents p ON p.parent_id = m.id WHERE m.account_id = ?
		), family(id) AS (
			SELECT id FROM parents
			UNION
			SELECT m.id FROM media m JOIN family p ON p.id = m.parent_id WHERE m.account_id = ?
		)
		SELECT `+mediaColumns+` FROM media WHERE id IN (SELECT id FROM family) AND hidden = 0 AND deleted_at IS NULL
		ORDER BY created_at, id`, item, account, account, account)
}

// Derived lists the account's results that took an item as a reference without being made from
// it, so they are not among its versions.
func (s *Store) Derived(ctx context.Context, account, item int64) ([]Media, error) {
	return s.galleryRows(ctx, `
		SELECT `+mediaColumns+` FROM media WHERE account_id = ? AND parent_id IS NOT ? AND hidden = 0 AND deleted_at IS NULL
			AND id IN (SELECT m.id FROM job_references r JOIN media m ON m.job_id = r.job_id WHERE r.media_id = ?
				-- An item no job made, such as an import, keeps its references in its settings.
				UNION ALL SELECT id FROM media WHERE account_id = ? AND job_id IS NULL AND settings ->> '$.references' IS NOT NULL
					AND EXISTS (SELECT 1 FROM json_each(media.settings, '$.references') WHERE value ->> 'id' = ?))
		ORDER BY created_at, id`, account, item, item, account, item)
}

func (s *Store) galleryRows(ctx context.Context, query string, args ...any) ([]Media, error) {
	rows, err := s.read.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (Media, error) { return scanMedia(rows) })
}

func (s *Store) EditMedia(ctx context.Context, account, id int64, title, notes *string) (Media, error) {
	return scanMedia(s.write.QueryRowContext(ctx, `UPDATE media SET title = coalesce(?1,title), title_auto = title_auto AND ?1 IS NULL, notes = coalesce(?2,notes)
		WHERE account_id = ?3 AND id = ?4 AND deleted_at IS NULL RETURNING `+mediaColumns, title, notes, account, id))
}

// A nil verdict undoes the latest change for this item.
func (s *Store) Verdict(ctx context.Context, account, id int64, verdict *string) (Media, error) {
	item, _, err := s.Rate(ctx, account, id, verdict)
	return item, err
}

// Rate is Verdict, also answering the verdict the item had, which a bulk Undo gives back.
func (s *Store) Rate(ctx context.Context, account, id int64, verdict *string) (item Media, was string, err error) {
	err = s.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT verdict FROM media WHERE account_id=? AND id=? AND deleted_at IS NULL", account, id).Scan(&was); err != nil {
			return err
		}
		var err error
		item, err = SetVerdict(ctx, tx, account, id, verdict)
		return err
	})
	return item, was, err
}

// LikeImported likes an item imported from something its account liked, unless the account rated it
// already. The outside like taught Taste, so this one doesn't teach it again.
func (s *Store) LikeImported(ctx context.Context, account, id int64) (Media, bool, error) {
	liked := false
	err := s.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches)
			SELECT id,verdict,?,0 FROM media WHERE id=? AND account_id=? AND verdict='neutral' AND deleted_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM media_verdicts WHERE media_id=media.id)`, time.Now().UnixMilli(), id, account)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil || n == 0 {
			return err
		}
		liked = true
		_, err = tx.ExecContext(ctx, "UPDATE media SET verdict='star' WHERE id=?", id)
		return err
	})
	if err != nil {
		return Media{}, false, err
	}
	item, err := s.Media(ctx, account, id)
	return item, liked, err
}

// SetVerdict records a media verdict inside a transaction, keeping its undo history.
func SetVerdict(ctx context.Context, tx *sql.Tx, account, id int64, verdict *string) (Media, error) {
	item, err := scanMedia(tx.QueryRowContext(ctx, "SELECT "+mediaColumns+" FROM media WHERE account_id=? AND id=? AND deleted_at IS NULL", account, id))
	if err != nil {
		return item, err
	}
	var next string
	if verdict == nil {
		err := tx.QueryRowContext(ctx, `DELETE FROM media_verdicts WHERE id =
			(SELECT id FROM media_verdicts WHERE media_id=? ORDER BY id DESC LIMIT 1) RETURNING previous`, id).Scan(&next)
		if err == sql.ErrNoRows {
			return item, nil
		}
		if err != nil {
			return item, err
		}
	} else {
		next = *verdict
		if next == item.Verdict {
			return item, nil
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous,created_at) VALUES (?,?,?)", id, item.Verdict, time.Now().UnixMilli()); err != nil {
			return item, err
		}
	}
	// Rating an archived item brings it back to the gallery.
	if item.Review == "archived" {
		item.Review = "reviewed"
	}
	item.Verdict = next
	_, err = tx.ExecContext(ctx, "UPDATE media SET verdict=?, review=? WHERE id=?", next, item.Review, id)
	return item, err
}

type GallerySet struct {
	ID int64 `json:"id"`
	// Name is the set's title, else its earliest item's title or prompt.
	Name string `json:"name"`
	// Prompt is its earliest item's.
	Prompt string `json:"prompt,omitempty"`
	// Title is the set's own title, when it has one.
	Title string `json:"title,omitempty"`
	// Notes say what the set was for, as whoever made it wrote them.
	Notes string `json:"notes,omitempty"`
	// Run is the name its origin finds the set by, such as a chat turn's "conversation:turn".
	Run string `json:"run,omitempty"`
	// Members counts the set's items the gallery lists by default, of the filter's kind if it names one.
	Members  int   `json:"members"`
	HasVideo bool  `json:"hasVideo"`
	Latest   int64 `json:"latest"`
	// Cover is the newest visible item, the first the set's media list shows.
	Cover int64 `json:"cover,omitempty"`
	// Origin, OriginRef, OriginDetail and Model are the earliest item's, as on Media.
	Origin       string `json:"origin"`
	OriginRef    string `json:"originRef,omitempty"`
	OriginDetail string `json:"originDetail,omitempty"`
	Model        string `json:"model"`
	Pinned       bool   `json:"pinned,omitempty"`
}

var setOrders = map[string]string{
	"": "sets.latest DESC", "newest": "sets.latest DESC", "oldest": "sets.latest ASC", "most": "shown DESC, sets.latest DESC",
	"fewest": "shown ASC, sets.latest DESC", "name": "lower(name) ASC", "nameReverse": "lower(name) DESC",
}

// ValidSetSort reports whether sort orders sets.
func ValidSetSort(sort string) bool {
	_, ok := setOrders[sort]
	return ok
}

// setsFrom is the sets with an item the filter keeps, joined to each one's first item as f.
func setsFrom(account int64, filter GalleryFilter) (string, []any) {
	where, args := galleryWhere(account, filter)
	// Single animations and edits belong to their parent item rather than standing as gallery runs;
	// trails (OriginRefPrefix != "") still list even when they have a single step.
	singleExcluded := ""
	if filter.OriginRefPrefix == "" {
		singleExcluded = " AND NOT (sets.members = 1 AND coalesce(f.action, '') IN ('animate', 'edit', 'video-edit', 'extend'))"
	}
	return `FROM sets LEFT JOIN media AS f ON f.id = sets.first_id
		WHERE sets.account_id = ? AND sets.members > 0` + singleExcluded + ` AND EXISTS (SELECT 1 FROM media INDEXED BY media_set WHERE media.set_id = sets.id AND ` + strings.Join(where, " AND ") + `)`,
		append([]any{account}, args...)
}

// Sets lists the sets with an item the filter keeps, in filter.Sort's order. Their times and covers
// are the whole set's visible items, which the sets table keeps; Most and Fewest rank by the count
// each one shows.
func (s *Store) Sets(ctx context.Context, account int64, filter GalleryFilter, offset, limit int) ([]GallerySet, error) {
	from, args := setsFrom(account, filter)
	// Without statistics, SQLite may search each set's items by the filter's indexes instead of by set.
	rows, err := s.read.QueryContext(ctx, `SELECT sets.id, sets.title, sets.notes, sets.origin_ref, coalesce(nullif(sets.title, ''), nullif(f.title, ''), f.prompt, '') AS name, coalesce(f.prompt, ''),
		(SELECT count(*) FROM media n INDEXED BY media_set WHERE n.set_id = sets.id AND (? = '' OR n.kind = ?) AND `+fmt.Sprintf(runMember, "n")+`) AS shown,
		EXISTS (SELECT 1 FROM media AS v WHERE v.set_id = sets.id AND v.kind = 'video' AND v.hidden = 0 AND v.deleted_at IS NULL),
		sets.latest, coalesce(sets.cover_id, 0), coalesce(f.origin, sets.origin), coalesce(f.origin_ref, ''), coalesce(f.origin_detail, ''), coalesce(f.model, ''), sets.pinned != 0
		`+from+`
		ORDER BY `+setOrders[filter.Sort]+`, sets.id LIMIT ? OFFSET ?`, append(append([]any{filter.Kind, filter.Kind}, args...), limit, offset)...)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (GallerySet, error) {
		var set GallerySet
		err := rows.Scan(&set.ID, &set.Title, &set.Notes, &set.Run, &set.Name, &set.Prompt, &set.Members, &set.HasVideo, &set.Latest, &set.Cover, &set.Origin, &set.OriginRef, &set.OriginDetail, &set.Model, &set.Pinned)
		return set, err
	})
}

// UpdateSet names, notes or pins one of the account's sets, leaving nil fields as they are; an empty title or notes clears it.
func (s *Store) UpdateSet(ctx context.Context, account, set int64, title, notes *string, pinned *bool) error {
	result, err := s.write.ExecContext(ctx, "UPDATE sets SET title = coalesce(?, title), notes = coalesce(?, notes), pinned = coalesce(?, pinned) WHERE account_id = ? AND id = ?",
		title, notes, pinned, account, set)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return cmp.Or(err, sql.ErrNoRows)
	}
	return nil
}

// NewSet makes an empty set for work that owns it, such as a Dream card (staged) or a comparison.
func NewSet(ctx context.Context, tx *sql.Tx, account int64, origin string, staged bool) (int64, error) {
	var id int64
	err := tx.QueryRowContext(ctx, "INSERT INTO sets (account_id, origin, staged, created_at) VALUES (?, ?, ?, ?) RETURNING id",
		account, origin, staged, time.Now().UnixMilli()).Scan(&id)
	return id, err
}

// NamedSet finds or makes the account's set an origin names, such as a Reddit post.
func (s *Store) NamedSet(ctx context.Context, account int64, origin, ref string) (int64, error) {
	return namedSet(ctx, s.write, account, origin, ref, time.Now().UnixMilli())
}

func namedSet(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account int64, origin, ref string, now int64) (int64, error) {
	var id int64
	err := db.QueryRowContext(ctx, `INSERT INTO sets (account_id, origin, origin_ref, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (account_id, origin, origin_ref) WHERE origin_ref <> '' DO UPDATE SET origin_ref = excluded.origin_ref
		RETURNING id`, account, origin, ref, now).Scan(&id)
	return id, err
}

// IsBulkImage reports whether media was made by a bulk image run (a batch of more than one image
// job, or a single image job that asked for more than one image). A comparison's jobs are one run,
// though a scouted one queues them in two.
func (s *Store) IsBulkImage(ctx context.Context, account, id int64, minImages int) (bool, error) {
	if minImages <= 0 {
		return false, nil
	}
	var bulk bool
	err := s.read.QueryRowContext(ctx, `SELECT EXISTS(
		SELECT 1 FROM media m JOIN jobs j ON j.id = m.job_id
		WHERE m.id = ?1 AND m.account_id = ?2 AND j.kind = 'image'
		  AND (
			coalesce(json_extract(j.request, '$.n'), 1) >= ?3
			OR (SELECT coalesce(sum(coalesce(json_extract(j2.request, '$.n'), 1)), 0)
				FROM jobs j2 WHERE j2.account_id = j.account_id AND j2.kind = 'image'
				  AND (j2.group_id = j.group_id OR j.origin = 'compare' AND j2.set_id = j.set_id)) >= ?3
		  )
	)`, id, account, minImages).Scan(&bulk)
	return bulk, err
}

// MaskedImage reports whether an image was made by an edit within a painted mask.
func (s *Store) MaskedImage(ctx context.Context, account, id int64) (bool, error) {
	var masked bool
	err := s.read.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM media m JOIN jobs j ON j.id = m.job_id
		WHERE m.id = ? AND m.account_id = ? AND json_extract(j.request, '$.mask') IS NOT NULL)`, id, account).Scan(&masked)
	return masked, err
}

// HasDraftUpgrade reports whether an image already has a queued, running or finished upgrade of
// action ("upscale" or "recreate"), so liking it again never duplicates the job.
func (s *Store) HasDraftUpgrade(ctx context.Context, account, id int64, action string) (bool, error) {
	var exists bool
	if action == "upscale" {
		err := s.read.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM jobs WHERE account_id = ?1 AND parent_id = ?2 AND kind = 'upscale' AND status NOT IN ('cancelled', 'failed')
		)`, account, id).Scan(&exists)
		return exists, err
	}
	err := s.read.QueryRowContext(ctx, `SELECT EXISTS(
		SELECT 1 FROM jobs WHERE account_id = ?1 AND parent_id = ?2 AND action = 'recreate' AND status NOT IN ('cancelled', 'failed')
	) OR EXISTS(
		SELECT 1 FROM media WHERE account_id = ?1 AND parent_id = ?2 AND action = 'recreate' AND deleted_at IS NULL
	)`, account, id).Scan(&exists)
	return exists, err
}
