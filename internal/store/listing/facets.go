package listing

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
	"golang.org/x/sync/errgroup"
)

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
	if err := s.db.ReadDB.QueryRowContext(ctx, "SELECT coalesce(max(revision), 0) FROM media_revisions WHERE account_id = ?", account).Scan(&revision); err != nil {
		return GalleryFacets{}, err
	}
	// A result read while the names were rebuilt is kept under the names it read.
	hour := time.Now().Unix() / 3600
	key, _ := json.Marshal(struct {
		Account, Names, Hour int64
		Filter               GalleryFilter
		FamilyModels         []string
		FamilyPrefixes       []string
	}{account, s.models.Names(), hour, filter, filter.FamilyModels, filter.FamilyPrefixes})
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
	rows, err := s.db.ReadDB.QueryContext(ctx, "WITH kept AS (SELECT id FROM media WHERE "+strings.Join(where, " AND ")+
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
		rows, err := s.db.ReadDB.QueryContext(gctx, kept+query, append(slices.Clone(args), more...)...)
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
			rows, err := s.db.ReadDB.QueryContext(gctx, facetNames)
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

// facetNames names each model and LoRA for a list without a model beside it, as Filters. One LoRA is
// often made for several base models under one name, so LoRAs sharing a name add their base.
const facetNames = `WITH named AS (SELECT kind, id, max(name) AS name, max(base) AS base FROM library_names WHERE name <> '' GROUP BY 1, 2)
	SELECT kind, id, CASE WHEN kind='lora' AND base <> '' AND count(*) OVER (PARTITION BY kind, name) > 1
		THEN name || ' (' || base || ')' ELSE name END FROM named`
