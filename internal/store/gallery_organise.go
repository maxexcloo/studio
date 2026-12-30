package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"golang.org/x/sync/errgroup"
)

type MediaMarks struct {
	Viewed *bool   `json:"viewed,omitempty"`
	Review *string `json:"review,omitempty"`
}

func (s *Store) MarkMedia(ctx context.Context, account, id int64, marks MediaMarks) (Media, error) {
	return markMedia(ctx, s.WriteDB, account, id, marks)
}

func markMedia(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account, id int64, marks MediaMarks) (Media, error) {
	return scanMedia(db.QueryRowContext(ctx, `UPDATE media SET viewed_at=CASE ?1 WHEN true THEN coalesce(viewed_at,?2) WHEN false THEN NULL ELSE viewed_at END,
		review=coalesce(?3,review)
		WHERE account_id=?4 AND id=?5 AND deleted_at IS NULL RETURNING `+mediaReturning,
		marks.Viewed, time.Now().UnixMilli(), marks.Review, account, id))
}

// MarkViewed marks ids as viewed and moves pending review items to reviewed in one write, or takes
// both back when viewed is false, returning the updated item IDs.
func (s *Store) MarkViewed(ctx context.Context, account int64, ids []int64, viewed bool) ([]int64, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	from, to := "pending", "reviewed"
	if !viewed {
		from, to = to, from
	}
	raw, _ := json.Marshal(ids)
	rows, err := s.WriteDB.QueryContext(ctx, `UPDATE media
		SET viewed_at=CASE WHEN ?4 THEN coalesce(viewed_at,?1) END,
			review=CASE review WHEN ?5 THEN ?6 ELSE review END
		WHERE account_id=?2 AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?3))
		RETURNING id`, time.Now().UnixMilli(), account, string(raw), viewed, from, to)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		return id, rows.Scan(&id)
	})
}

type GalleryPeriod struct {
	// Period is a day (2006-01-02), month (2006-01) or year (2006) in the reader's time zone, or undated.
	Period string `json:"period"`
	Items  int    `json:"items"`
}

var periodLengths = map[string]int{"day": 10, "month": 7, "year": 4}

// ValidPeriod reports whether period groups the timeline.
func ValidPeriod(period string) bool { return periodLengths[period] != 0 }

// zoneOffset is SQL for the milliseconds a zone is ahead of UTC at column's time: the zone's
// offsets from first to last become one CASE.
func zoneOffset(zone *time.Location, column string, first, last sql.NullInt64) string {
	if !first.Valid {
		return "0"
	}
	var changes string
	for at := time.UnixMilli(first.Int64).In(zone); ; {
		_, seconds := at.Zone()
		_, end := at.ZoneBounds()
		if end.IsZero() || end.UnixMilli() > last.Int64 {
			if changes == "" {
				return fmt.Sprint(seconds * 1000)
			}
			return fmt.Sprintf("CASE%s ELSE %d END", changes, seconds*1000)
		}
		changes += fmt.Sprintf(" WHEN %s < %d THEN %d", column, end.UnixMilli(), seconds*1000)
		at = end
	}
}

// Timeline counts the items a filter keeps per period, in the gallery's date order, undated last.
// SQLite groups by local date.
func (s *Store) Timeline(ctx context.Context, account int64, filter GalleryFilter, zone *time.Location, period string) ([]GalleryPeriod, error) {
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return nil, err
	}
	clause := strings.Join(where, " AND ")
	// The zone's offsets span the account's dated items, which the gallery's index reads from its ends
	// rather than by finding the filter's own.
	var first, last sql.NullInt64
	if err := s.ReadDB.QueryRowContext(ctx, `SELECT (SELECT min(created_at) FROM media WHERE account_id = ?1 AND (deleted_at IS NOT NULL) = 0 AND created_at > 0),
		(SELECT max(created_at) FROM media WHERE account_id = ?1 AND (deleted_at IS NOT NULL) = 0 AND created_at > 0)`, account).
		Scan(&first, &last); err != nil {
		return nil, err
	}
	offset := zoneOffset(zone, "created_at", first, last)
	direction := "DESC"
	if filter.Sort == "oldest" {
		direction = "ASC"
	}
	rows, err := s.ReadDB.QueryContext(ctx, fmt.Sprintf(`SELECT CASE WHEN created_at <= 0 THEN 'undated'
		ELSE substr(date((created_at + %s) / 1000, 'unixepoch'), 1, %d) END AS period, count(*) FROM media WHERE %s
		GROUP BY 1 ORDER BY period = 'undated', period %s`, offset, periodLengths[period], clause, direction), args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (GalleryPeriod, error) {
		var p GalleryPeriod
		err := rows.Scan(&p.Period, &p.Items)
		return p, err
	})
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

type FacetValue struct {
	Value string `json:"value"`
	Count int    `json:"count"`
	// Label names a value for people: a model or LoRA as its record does (LoRAs sharing a name add their base), a size or aspect in Title Case.
	Label string `json:"label,omitempty"`
}

// TagLimit is how many tags the filters list, the most used first; a search finds the rest.
const TagLimit = 50

// GalleryFacets lists what the filters can choose among the items a filter keeps, with counts.
// Tags holds the most used and the chosen, and MoreTags says the gallery holds others.
type GalleryFacets struct {
	Families    []FacetValue `json:"families"`
	Models      []FacetValue `json:"models"`
	LoRAs       []FacetValue `json:"loras"`
	Characters  []FacetValue `json:"characters"`
	Tags        []FacetValue `json:"tags"`
	MoreTags    bool         `json:"moreTags"`
	Sizes       []FacetValue `json:"sizes"`
	Aspects     []FacetValue `json:"aspects"`
	Origins     []FacetValue `json:"origins"`
	Dates       []FacetValue `json:"dates"`
	Lengths     []FacetValue `json:"lengths"`
	Ratings     []FacetValue `json:"ratings"`
	Viewed      []FacetValue `json:"viewed"`
	Comparisons []FacetValue `json:"comparisons"`
	HasVersions bool         `json:"hasVersions"`
}

// Facets keeps each result until the account's media revision moves. Reading the revision first
// means a kept result is never older than it. Collections, comparisons, viewed and review marks
// and searched text change apart from the revision, so facets filtered by them are always read afresh.
func (s *Store) Facets(ctx context.Context, account int64, filter GalleryFilter) (GalleryFacets, error) {
	var revision int64
	if err := s.ReadDB.QueryRowContext(ctx, "SELECT coalesce(max(revision), 0) FROM media_revisions WHERE account_id = ?", account).Scan(&revision); err != nil {
		return GalleryFacets{}, err
	}
	// A result read while the names were rebuilt is kept under the names it read.
	hour := time.Now().Unix() / 3600
	key, _ := json.Marshal(struct {
		Account, Names, Hour int64
		Filter               GalleryFilter
		FamilyModels         []string
		FamilyPrefixes       []string
	}{account, s.Models.Names(), hour, filter, filter.FamilyModels, filter.FamilyPrefixes})
	// Days moves with the clock, which no revision follows, and the key leaves out IDs.
	keep := len(filter.IDs) == 0 && filter.Collection == "" && filter.Comparison == "" && filter.Viewed == nil && filter.Review == "" && filter.Search == "" && filter.Days == 0
	if hit, ok := s.facets.get(string(key)); ok && keep && hit.revision == revision {
		out := hit.value
		// Viewed marks and comparisons move apart from media_revisions, so refresh them live.
		if live, err := s.readFacets(ctx, account, filter, "live", ""); err == nil {
			out.Viewed, out.Comparisons = live.Viewed, live.Comparisons
		}
		return out, nil
	}
	// Read once for every facet below.
	if err := s.find(ctx, account, &filter); err != nil {
		return GalleryFacets{}, err
	}
	out, err := s.readFacets(ctx, account, filter, "", "")
	if err != nil {
		return out, err
	}
	// A facet in use counts its values as if it weren't, so another of them can join it.
	type widen struct {
		facet  string
		active bool
		clear  func(*GalleryFilter)
		apply  func(*GalleryFacets, GalleryFacets)
	}
	widens := []widen{
		{"models", len(filter.Models) > 0, func(f *GalleryFilter) { f.Models = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Models = w.Models }},
		{"loras", len(filter.LoRAs) > 0, func(f *GalleryFilter) { f.LoRAs = nil }, func(g *GalleryFacets, w GalleryFacets) { g.LoRAs = w.LoRAs }},
		{"characters", len(filter.Characters) > 0, func(f *GalleryFilter) { f.Characters = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Characters = w.Characters }},
		{"tags", len(filter.Tags) > 0, func(f *GalleryFilter) { f.Tags = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Tags, g.MoreTags = w.Tags, w.MoreTags }},
		{"sizes", len(filter.Sizes) > 0, func(f *GalleryFilter) { f.Sizes = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Sizes = w.Sizes }},
		{"aspects", len(filter.Aspects) > 0, func(f *GalleryFilter) { f.Aspects = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Aspects = w.Aspects }},
		{"origins", len(filter.Origins) > 0, func(f *GalleryFilter) { f.Origins = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Origins = w.Origins }},
		{"dates", filter.From != nil || filter.Days > 0, func(f *GalleryFilter) { f.From, f.Days = nil, 0 }, func(g *GalleryFacets, w GalleryFacets) { g.Dates = w.Dates }},
		{"lengths", filter.MinDuration != nil || filter.MaxDuration != nil, func(f *GalleryFilter) { f.MinDuration, f.MaxDuration = nil, nil }, func(g *GalleryFacets, w GalleryFacets) { g.Lengths = w.Lengths }},
		// Ratings count across all verdicts (including hidden/disliked) so Disliked appears whenever disliked items exist.
		{"ratings", filter.Verdict != "any", func(f *GalleryFilter) { f.Verdict = "any" }, func(g *GalleryFacets, w GalleryFacets) { g.Ratings = w.Ratings }},
		{"viewed", filter.Viewed != nil, func(f *GalleryFilter) { f.Viewed = nil }, func(g *GalleryFacets, w GalleryFacets) { g.Viewed = w.Viewed }},
		{"comparisons", filter.Comparison != "", func(f *GalleryFilter) { f.Comparison = "" }, func(g *GalleryFacets, w GalleryFacets) { g.Comparisons = w.Comparisons }},
		{"versions", filter.Originals, func(f *GalleryFilter) { f.Originals = false }, func(g *GalleryFacets, w GalleryFacets) { g.HasVersions = w.HasVersions }},
	}
	results := make([]GalleryFacets, len(widens))
	group, gctx := errgroup.WithContext(ctx)
	for i, own := range widens {
		if !own.active {
			continue
		}
		group.Go(func() error {
			without := filter
			own.clear(&without)
			wider, err := s.readFacets(gctx, account, without, own.facet, "")
			if err != nil {
				return err
			}
			if own.facet == "tags" {
				if err := s.chosenTags(gctx, account, without, filter.Tags, &wider); err != nil {
					return err
				}
			}
			results[i] = wider
			return nil
		})
	}
	if err = group.Wait(); err != nil {
		return out, err
	}
	for i, own := range widens {
		if own.active {
			own.apply(&out, results[i])
		}
	}
	if keep {
		s.facets.put(string(key), revised[GalleryFacets]{revision, out})
	}
	return out, nil
}

// Tags counts the most used tags whose name holds the search, as if no tag were chosen.
func (s *Store) Tags(ctx context.Context, account int64, filter GalleryFilter, search string) ([]FacetValue, error) {
	filter.Tags = nil
	out, err := s.readFacets(ctx, account, filter, "tags", search)
	return out.Tags, err
}

// chosenTags adds the chosen tags the most used left out, so each still shows its count.
func (s *Store) chosenTags(ctx context.Context, account int64, filter GalleryFilter, chosen []string, out *GalleryFacets) error {
	chosen = slices.DeleteFunc(slices.Clone(chosen), func(tag string) bool {
		return slices.ContainsFunc(out.Tags, func(v FacetValue) bool { return v.Value == tag })
	})
	if len(chosen) == 0 {
		return nil
	}
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return err
	}
	for _, tag := range chosen {
		args = append(args, tag)
	}
	rows, err := s.ReadDB.QueryContext(ctx, "WITH kept AS (SELECT id FROM media WHERE "+strings.Join(where, " AND ")+
		") SELECT t.tag, count(*) FROM kept JOIN media_tags t ON t.media_id = kept.id WHERE t.tag IN (?"+strings.Repeat(",?", len(chosen)-1)+") GROUP BY 1 ORDER BY 2 DESC, 1", args...)
	if err != nil {
		return err
	}
	more, err := database.Collect(rows, func(rows *sql.Rows) (FacetValue, error) {
		var v FacetValue
		err := rows.Scan(&v.Value, &v.Count)
		return v, err
	})
	out.Tags = append(out.Tags, more...)
	return err
}

// readFacets counts every facet, or only the one named; tags are the most used whose name holds the search.
func (s *Store) readFacets(ctx context.Context, account int64, filter GalleryFilter, only, search string) (GalleryFacets, error) {
	// Facets counts these again without their own filter when they are in use, so here they wait for that.
	widened := map[string]bool{"loras": len(filter.LoRAs) > 0, "characters": len(filter.Characters) > 0, "tags": len(filter.Tags) > 0}
	want := func(facet string) bool { return only == facet || only == "" && !widened[facet] }
	where, args, err := s.galleryWhere(ctx, account, &filter)
	if err != nil {
		return GalleryFacets{}, err
	}
	kept := "WITH kept AS (SELECT id, job_id, " + models.Resolved("model", "media.model") + " AS model, width, height, origin, created_at, duration, verdict, viewed_at, parent_id FROM media WHERE " + strings.Join(where, " AND ") + ") "
	var sizes strings.Builder
	sizes.WriteString("CASE WHEN width <= 0 OR height <= 0 THEN ''")
	for _, band := range GallerySizes {
		sizes.WriteString(fmt.Sprintf(" WHEN max(width, height) BETWEEN %d AND %d THEN '%s'", band.Min, band.Max, band.ID))
	}
	var aspects strings.Builder
	aspects.WriteString("CASE WHEN width <= 0 OR height <= 0 THEN ''")
	for _, id := range slices.Sorted(maps.Keys(GalleryAspects)) {
		aspects.WriteString(" WHEN " + GalleryAspects[id] + " THEN '" + id + "'")
	}
	out := GalleryFacets{
		Families: []FacetValue{}, Models: []FacetValue{}, LoRAs: []FacetValue{}, Characters: []FacetValue{}, Tags: []FacetValue{},
		Sizes: []FacetValue{}, Aspects: []FacetValue{}, Origins: []FacetValue{},
		Dates: []FacetValue{}, Lengths: []FacetValue{}, Ratings: []FacetValue{}, Viewed: []FacetValue{}, Comparisons: []FacetValue{},
	}
	counts := map[*[]FacetValue]map[string]int{&out.Models: {}, &out.Sizes: {}, &out.Aspects: {}, &out.Origins: {}}
	labels := map[string]string{}
	// Non-correlated IN builds one small ephemeral set of compared IDs instead of running per-row EXISTS.
	const comparedIDs = `kept.id IN (SELECT media_id FROM compared_media WHERE media_id IS NOT NULL
		UNION SELECT m.id FROM compared_media c JOIN media m ON m.job_id = c.job_id WHERE c.job_id IS NOT NULL)`

	scan := func(gctx context.Context, query string, row func(*sql.Rows) error, more ...any) error {
		// Several facets at a time leave the other reads their connections.
		select {
		case s.counting <- struct{}{}:
			defer func() { <-s.counting }()
		case <-gctx.Done():
			return gctx.Err()
		}
		rows, err := s.ReadDB.QueryContext(gctx, kept+query, append(slices.Clone(args), more...)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := row(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	listed := func(target *[]FacetValue) func(*sql.Rows) error {
		return func(rows *sql.Rows) error {
			var v FacetValue
			err := rows.Scan(&v.Value, &v.Count)
			*target = append(*target, v)
			return err
		}
	}

	var (
		total, d1, d7, d30, d365, viewedN, unviewedN, derivedN, origN, comparedN int
		ratingCounts                                                             = map[string]int{}
	)
	lengths := make([]int, len(GalleryLengths))
	group, gctx := errgroup.WithContext(ctx)

	if want("tags") {
		group.Go(func() error {
			err := scan(gctx, "SELECT t.tag, count(*) FROM kept JOIN media_tags t ON t.media_id = kept.id WHERE ? = '' OR instr(lower(t.tag), lower(?)) > 0 GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ?",
				listed(&out.Tags), search, search, TagLimit+1)
			if out.MoreTags = len(out.Tags) > TagLimit; out.MoreTags {
				out.Tags = out.Tags[:TagLimit]
			}
			return err
		})
	}
	if want("models") || want("sizes") || want("aspects") || want("origins") {
		group.Go(func() error {
			return scan(gctx, "SELECT model, "+sizes.String()+" END, "+aspects.String()+" END, origin, count(*) FROM kept GROUP BY 1, 2, 3, 4",
				func(rows *sql.Rows) error {
					var model, size, aspect, origin string
					var n int
					if err := rows.Scan(&model, &size, &aspect, &origin, &n); err != nil {
						return err
					}
					for target, value := range map[*[]FacetValue]string{&out.Models: model, &out.Sizes: size, &out.Aspects: aspect, &out.Origins: origin} {
						if value != "" {
							counts[target][value] += n
						}
					}
					return nil
				})
		})
	}
	if only == "live" {
		group.Go(func() error {
			return scan(gctx, `SELECT count(*),
				coalesce(sum(viewed_at IS NOT NULL), 0),
				coalesce(sum(viewed_at IS NULL), 0),
				coalesce(sum(`+comparedIDs+`), 0)
				FROM kept`, func(rows *sql.Rows) error {
				return rows.Scan(&total, &viewedN, &unviewedN, &comparedN)
			})
		})
	} else if want("dates") || want("lengths") || want("viewed") || want("versions") || want("comparisons") {
		group.Go(func() error {
			now := time.Now().UnixMilli()
			var lengthSums strings.Builder
			counted := []any{&total, &d1, &d7, &d30, &d365}
			for i, l := range GalleryLengths {
				lengthSums.WriteString("coalesce(sum(" + l.where() + "), 0),")
				counted = append(counted, &lengths[i])
			}
			counted = append(counted, &viewedN, &unviewedN, &derivedN, &origN, &comparedN)
			since := func(days int) int64 { return ((now - int64(days)*86_400_000) / 3_600_000) * 3_600_000 }
			return scan(gctx, `SELECT count(*),
				coalesce(sum(created_at >= ?), 0),
				coalesce(sum(created_at >= ?), 0),
				coalesce(sum(created_at >= ?), 0),
				coalesce(sum(created_at >= ?), 0),
				`+lengthSums.String()+`
				coalesce(sum(viewed_at IS NOT NULL), 0),
				coalesce(sum(viewed_at IS NULL), 0),
				coalesce(sum(parent_id IS NOT NULL), 0),
				coalesce(sum(parent_id IS NULL), 0),
				coalesce(sum(`+comparedIDs+`), 0)
				FROM kept`, func(rows *sql.Rows) error {
				return rows.Scan(counted...)
			}, since(1), since(7), since(30), since(365))
		})
	}
	// When only == "" and Verdict != "any", Facets() immediately widens ratings with Verdict = "any".
	if only == "ratings" || (only == "" && filter.Verdict == "any") {
		group.Go(func() error {
			return scan(gctx, "SELECT verdict, count(*) FROM kept WHERE verdict IN ('star', 'neutral', 'hide') GROUP BY 1",
				func(rows *sql.Rows) error {
					var v string
					var n int
					if err := rows.Scan(&v, &n); err != nil {
						return err
					}
					ratingCounts[v] = n
					return nil
				})
		})
	}
	if want("loras") {
		group.Go(func() error {
			return scan(gctx, "SELECT "+models.Resolved("lora", "l.name")+", count(*) FROM kept JOIN media_loras l ON l.media_id = kept.id GROUP BY 1 ORDER BY 2 DESC, 1",
				listed(&out.LoRAs))
		})
	}
	if want("characters") {
		group.Go(func() error {
			return scan(gctx, "SELECT CAST(c.id AS TEXT), c.name, count(DISTINCT kept.id) FROM kept JOIN shown_characters s ON s.media_id = kept.id JOIN characters c ON c.id = s.character_id GROUP BY c.id ORDER BY 3 DESC, 2",
				func(rows *sql.Rows) error {
					var v FacetValue
					err := rows.Scan(&v.Value, &v.Label, &v.Count)
					out.Characters = append(out.Characters, v)
					return err
				})
		})
	}
	if want("models") || want("loras") {
		group.Go(func() error {
			rows, err := s.ReadDB.QueryContext(gctx, facetNames)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var kind, id, name string
				if err := rows.Scan(&kind, &id, &name); err != nil {
					return err
				}
				labels[kind+"\x00"+id] = name
			}
			return rows.Err()
		})
	}

	err = group.Wait()
	if want("dates") {
		prev := 0
		for _, r := range []struct {
			id string
			n  int
		}{{"today", d1}, {"week", d7}, {"month", d30}, {"year", d365}} {
			if r.n > 0 && r.n < total && r.n > prev {
				out.Dates = append(out.Dates, FacetValue{Value: r.id, Count: r.n})
				prev = r.n
			}
		}
	}
	if want("lengths") {
		for i, l := range GalleryLengths {
			if lengths[i] > 0 {
				out.Lengths = append(out.Lengths, FacetValue{Value: l.ID, Count: lengths[i]})
			}
		}
	}
	if want("viewed") || only == "live" {
		if unviewedN > 0 {
			out.Viewed = append(out.Viewed, FacetValue{Value: "unviewed", Count: unviewedN})
		}
		if viewedN > 0 {
			out.Viewed = append(out.Viewed, FacetValue{Value: "viewed", Count: viewedN})
		}
	}
	if want("versions") {
		out.HasVersions = derivedN > 0 && origN > 0
	}
	if only == "ratings" || (only == "" && filter.Verdict == "any") {
		for _, id := range []string{"star", "neutral", "hide"} {
			if n := ratingCounts[id]; n > 0 {
				out.Ratings = append(out.Ratings, FacetValue{Value: id, Count: n})
			}
		}
	}
	if want("comparisons") || only == "live" {
		if comparedN > 0 {
			out.Comparisons = append(out.Comparisons, FacetValue{Value: "compared", Count: comparedN})
		}
		if standaloneN := total - comparedN; standaloneN > 0 {
			out.Comparisons = append(out.Comparisons, FacetValue{Value: "standalone", Count: standaloneN})
		}
	}
	sizeOrder := func(id string) int {
		return slices.IndexFunc(GallerySizes, func(band GallerySize) bool {
			return band.ID == id
		})
	}
	label := func(kind, value string) string { return cmp.Or(labels[kind+"\x00"+value], value) }
	for i, v := range out.LoRAs {
		out.LoRAs[i].Label = label("lora", v.Value)
	}
	for target, values := range counts {
		for value, n := range values {
			v := FacetValue{Value: value, Count: n}
			switch target {
			case &out.Models:
				v.Label = label("model", value)
			case &out.Sizes:
				v.Label = GallerySizes[sizeOrder(value)].Label
			case &out.Aspects:
				v.Label = strings.ToUpper(value[:1]) + value[1:]
			}
			*target = append(*target, v)
		}
		slices.SortFunc(*target, func(a, b FacetValue) int {
			switch target {
			case &out.Models:
				return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
			case &out.Sizes:
				return cmp.Compare(sizeOrder(a.Value), sizeOrder(b.Value))
			}
			return cmp.Compare(a.Value, b.Value)
		})
	}
	return out, err
}

type Collection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Count is how many of its items the gallery lists, and Kinds how many of each kind.
	Count int            `json:"count"`
	Kinds map[string]int `json:"kinds"`
}

// collectionKinds counts what a collection c lists by kind, as an object.
var collectionKinds = `(SELECT json_group_object(kind, n) FROM (SELECT m.kind AS kind, count(*) AS n
	   FROM gallery_collection_media r JOIN media m ON m.id=r.media_id
	   WHERE r.account_id=c.account_id AND r.collection_id=c.id AND ` + fmt.Sprintf(runMember, "m") + ` GROUP BY m.kind))`

func (c *Collection) counted(kinds string) error {
	c.Count, c.Kinds = 0, nil
	err := json.Unmarshal([]byte(kinds), &c.Kinds)
	for _, n := range c.Kinds {
		c.Count += n
	}
	return err
}

func (s *Store) Collections(ctx context.Context, account int64) ([]Collection, error) {
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT c.id,c.name,`+collectionKinds+` FROM gallery_collections c
	   WHERE c.account_id=? ORDER BY c.name,c.id`, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Collection, error) {
		var c Collection
		var kinds string
		if err := rows.Scan(&c.ID, &c.Name, &kinds); err != nil {
			return c, err
		}
		return c, c.counted(kinds)
	})
}

// askedMedia is the items a list of IDs (?2) stands for among an account's (?1): an upscaled copy
// stands for the item it belongs to, as in visibleIDs.
const askedMedia = `SELECT DISTINCT iif(m.hidden=1 AND m.action='upscale',coalesce(m.parent_id,m.id),j.value) AS id
	   FROM json_each(?2) j LEFT JOIN media m ON m.id=j.value AND m.account_id=?1`

// CollectionsHolding is the IDs of the account's collections that hold every one of ids.
func (s *Store) CollectionsHolding(ctx context.Context, account int64, ids []int64) ([]string, error) {
	rows, err := s.ReadDB.QueryContext(ctx, `WITH asked AS (`+askedMedia+`)
	   SELECT r.collection_id FROM gallery_collection_media r WHERE r.account_id=?1 AND r.media_id IN (SELECT id FROM asked)
	   GROUP BY r.collection_id HAVING count(*)=(SELECT count(*) FROM asked) ORDER BY r.collection_id`, account, jsonIDs(ids))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var id string
		err := rows.Scan(&id)
		return id, err
	})
}

func (s *Store) SaveCollection(ctx context.Context, account int64, c Collection, ids *[]int64) (Collection, error) {
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO gallery_collections VALUES (?,?,?)
		   ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name`, account, c.ID, c.Name); err != nil {
			return err
		}
		if ids != nil {
			if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media WHERE account_id=? AND collection_id=?`, account, c.ID); err != nil {
				return err
			}
			if err := collectMedia(ctx, tx, account, c.ID, *ids); err != nil {
				return err
			}
		}
		return countCollection(ctx, tx, account, &c)
	})
	return c, err
}

// ChangeCollectionMedia adds or removes ids in one transaction, leaving other members untouched.
// Adding refuses media the account cannot see; adding a member twice is harmless.
func (s *Store) ChangeCollectionMedia(ctx context.Context, account int64, id string, ids []int64, add bool) (Collection, error) {
	c := Collection{ID: id}
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT name FROM gallery_collections WHERE account_id=? AND id=?`, account, id).Scan(&c.Name); err != nil {
			return err
		}
		if add {
			if err := collectMedia(ctx, tx, account, id, ids); err != nil {
				return err
			}
		} else if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media
		   WHERE account_id=?1 AND collection_id=?3 AND media_id IN (`+askedMedia+`)`, account, jsonIDs(ids), id); err != nil {
			return err
		}
		return countCollection(ctx, tx, account, &c)
	})
	return c, err
}

// collectMedia adds the visible items ids stand for to a collection.
func collectMedia(ctx context.Context, tx *sql.Tx, account int64, id string, ids []int64) error {
	ids, err := visibleIDs(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO gallery_collection_media SELECT ?1,?2,j.value FROM json_each(?3) j
	   WHERE true ON CONFLICT DO NOTHING`, account, id, jsonIDs(ids))
	return err
}

func countCollection(ctx context.Context, tx *sql.Tx, account int64, c *Collection) error {
	var kinds string
	if err := tx.QueryRowContext(ctx, `SELECT `+collectionKinds+` FROM gallery_collections c WHERE c.account_id=? AND c.id=?`,
		account, c.ID).Scan(&kinds); err != nil {
		return err
	}
	return c.counted(kinds)
}

func (s *Store) DeleteCollection(ctx context.Context, account int64, id string) error {
	return s.WriteDB.QueryRowContext(ctx, `DELETE FROM gallery_collections WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}

// ReportMedia records an item's issue, marks it reviewed and takes off any like, together.
func (s *Store) ReportMedia(ctx context.Context, account, id int64, issue string) (Media, error) {
	return scanMedia(s.WriteDB.QueryRowContext(ctx, `UPDATE media SET issue=?1, review='reviewed', verdict=CASE verdict WHEN 'star' THEN 'neutral' ELSE verdict END
		WHERE account_id=?2 AND id=?3 AND deleted_at IS NULL RETURNING `+mediaReturning, issue, account, id))
}

// GalleryCounts is how many items each page of the gallery holds.
type GalleryCounts struct {
	All      int `json:"all"`
	Archived int `json:"archived"`
	// Best reports whether Best First can rank the account's items, which the route fills in.
	Best bool `json:"best"`
	// Chats is how many tiles the Chats view lists: one per chat.
	Chats   int `json:"chats"`
	Civitai int `json:"civitai"`
	// Compared is how many of All a comparison includes.
	Compared int `json:"compared"`
	// Comparisons is how many tiles the Comparisons view lists: one per comparison in use.
	Comparisons int `json:"comparisons"`
	Disliked    int `json:"disliked"`
	Dream       int `json:"dream"`
	Imported    int `json:"imported"`
	Liked       int `json:"liked"`
	Reddit      int `json:"reddit"`
	Review      int `json:"review"`
	// Runs is how many tiles the Runs view lists: one per run and one per item in no run.
	Runs    int `json:"runs"`
	Uploads int `json:"uploads"`
}

// CountPages counts what the gallery's pages hold for one kind of output; Review counts what its
// page opens on, the pending items not yet viewed. One covering scan of media_listed counts the
// plain views and Chats; grouped sets and comparisons run beside it on their own connections.
func (s *Store) CountPages(ctx context.Context, account int64, kind string) (GalleryCounts, error) {
	var out GalleryCounts
	var soloRuns, setRuns int
	group, ctx := errgroup.WithContext(ctx)
	group.Go(func() error {
		listed := "NOT " + provenance.ImportedSQL + " AND review <> 'archived' AND verdict <> 'hide'"
		imp := provenance.ImportedSQL + " AND review <> 'archived' AND verdict <> 'hide'"
		return s.ReadDB.QueryRowContext(ctx, `SELECT
			coalesce(sum(`+listed+`), 0),
			coalesce(sum(`+listed+` AND origin = 'dream'), 0),
			coalesce(sum(`+listed+` AND verdict = 'star'), 0),
			coalesce(sum(NOT `+provenance.ImportedSQL+` AND review = 'pending' AND verdict = 'neutral' AND viewed_at IS NULL), 0),
			coalesce(sum(`+imp+`), 0),
			coalesce(sum(`+imp+` AND origin = 'civitai'), 0),
			coalesce(sum(`+imp+` AND origin = 'reddit'), 0),
			coalesce(sum(`+imp+` AND `+provenance.UploadedSQL+`), 0),
			coalesce(sum(NOT `+provenance.ImportedSQL+` AND review = 'archived' AND verdict <> 'hide'), 0),
			coalesce(sum(NOT `+provenance.ImportedSQL+` AND review <> 'archived' AND verdict = 'hide'), 0),
			coalesce(sum(`+listed+` AND set_id IS NULL), 0)
			FROM media
			WHERE account_id = ? AND kind = ? AND hidden = 0 AND (deleted_at IS NOT NULL) = 0`, account, kind).
			Scan(&out.All, &out.Dream, &out.Liked, &out.Review,
				&out.Imported, &out.Civitai, &out.Reddit, &out.Uploads,
				&out.Archived, &out.Disliked, &soloRuns)
	})
	group.Go(func() error {
		return s.ReadDB.QueryRowContext(ctx, `SELECT count(DISTINCT origin_ref)
			FROM media INDEXED BY media_origin_ref
			WHERE account_id = ? AND origin_ref <> '' AND origin_ref NOT LIKE 'trail:%'
				AND origin = 'chat' AND kind = ? AND hidden = 0 AND deleted_at IS NULL
				AND verdict <> 'hide' AND review <> 'archived'`, account, kind).Scan(&out.Chats)
	})
	group.Go(func() error {
		// SQLite guarantees bare columns in a GROUP BY with one max() come from the max row.
		return s.ReadDB.QueryRowContext(ctx, `SELECT count(*) FROM (
			SELECT origin, max(printf('%020d.%020d', created_at, id))
			FROM media
			WHERE account_id = ? AND kind = ? AND hidden = 0 AND (deleted_at IS NOT NULL) = 0
				AND verdict <> 'hide' AND review <> 'archived' AND set_id IS NOT NULL
			GROUP BY set_id
		) WHERE NOT `+provenance.ImportedSQL, account, kind).Scan(&setRuns)
	})
	for count, filter := range map[*int]GalleryFilter{
		&out.Compared:    {Kind: kind, Comparison: "compared"},
		&out.Comparisons: {Kind: kind, Comparisons: true},
	} {
		group.Go(func() (err error) {
			*count, err = s.CountGallery(ctx, account, filter)
			return err
		})
	}
	err := group.Wait()
	out.Runs = soloRuns + setRuns
	return out, err
}

// ArchiveUnrated archives up to limit composer and MCP results made before `before` that nobody
// rated, reviewed, kept or used: no collection, comparison, trail, storyboard, character, job or pinned reference, or version holds
// them. Archived items leave the gallery but for its Archived view, and a rating brings one back.
// It returns the archived IDs by account.
func (s *Store) ArchiveUnrated(ctx context.Context, before int64, limit int) (map[int64][]int64, error) {
	out := map[int64][]int64{}
	err := s.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE media SET review='archived' WHERE id IN (
			SELECT id FROM media WHERE review='pending' AND verdict='neutral' AND hidden=0 AND deleted_at IS NULL
				AND origin IN ('composer','mcp') AND created_at > 0 AND created_at < ?1
				AND origin_ref NOT LIKE 'trail:%' AND origin_ref NOT LIKE 'storyboard:%'
				AND NOT EXISTS (SELECT 1 FROM gallery_collection_media c WHERE c.media_id=media.id)
				AND NOT EXISTS (SELECT 1 FROM job_references r WHERE r.media_id=media.id)
				AND NOT EXISTS (SELECT 1 FROM reference_assets r WHERE r.media_id=media.id)
				AND NOT EXISTS (SELECT 1 FROM characters ch WHERE ch.face=media.id OR ch.body=media.id OR ch.scene=media.id OR ch.angle=media.id OR ch.expressions=media.id OR ch.turnaround=media.id)
				AND NOT EXISTS (SELECT 1 FROM media v WHERE v.parent_id=media.id)
				AND NOT `+compared+`
			LIMIT ?2) RETURNING account_id, id`, before, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var account, id int64
			if err := rows.Scan(&account, &id); err != nil {
				return err
			}
			out[account] = append(out[account], id)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		// The gallery's counts leave archived items out, and review alone doesn't move the revision they are kept by.
		for account := range out {
			if err := characters.CountAgain(ctx, tx, account); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

// facetNames names each model and LoRA for a list without a model beside it, as Filters. One LoRA is
// often made for several base models under one name, so LoRAs sharing a name add their base.
const facetNames = `WITH named AS (SELECT kind, id, max(name) AS name, max(base) AS base FROM library_names WHERE name <> '' GROUP BY 1, 2)
	SELECT kind, id, CASE WHEN kind='lora' AND base <> '' AND count(*) OVER (PARTITION BY kind, name) > 1
		THEN name || ' (' || base || ')' ELSE name END FROM named`
