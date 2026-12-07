package legacy

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/store"
)

type rawRecord struct {
	key, kind string
	owner     *int64
	value     string
}

func (i *importer) documents(ctx context.Context) error {
	rows, err := i.source.db.QueryContext(ctx, `SELECT name,value FROM studio_documents WHERE
		name LIKE 'preferences:%' OR name LIKE 'dream:%' OR name LIKE 'taste:%' ORDER BY name`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name, value string
		if err := rows.Scan(&name, &value); err != nil {
			return err
		}
		kind, id, _ := strings.Cut(name, ":")
		owner, known := i.owners[id]
		if !known {
			i.mismatch("document owner missing from accounts", name)
		}
		if kind != "preferences" {
			i.stats.History++
			if !i.dry {
				var key *int64
				if known {
					key = &owner
				}
				i.history = append(i.history, rawRecord{name, kind, key, value})
			}
			continue
		}
		if !known {
			continue
		}
		var preferences struct {
			Appearance *struct {
				Background   *store.Theme
				Colour       *store.Accent
				ColourScheme *store.ColourScheme
				Layout       *store.Layout
				Motion       *store.Motion
				Rounding     *store.Corners
			}
			GalleryWork      *store.GalleryWork
			LoRAs            *bool
			TileCaptions     *bool
			UncensoredModels *bool
			CivitaiBookmarks []civitai.LegacyPage
			RedlibFeeds      []reddit.LegacyFeed
			GalleryViews     []struct {
				ID, Name, Search, Sort string
				Filters                json.RawMessage
			}
		}
		if err := json.Unmarshal([]byte(value), &preferences); err != nil {
			return err
		}
		if !i.dry && (preferences.LoRAs != nil || preferences.UncensoredModels != nil) {
			off := map[string]bool{}
			if preferences.LoRAs != nil {
				off["loras"] = !*preferences.LoRAs
			}
			if preferences.UncensoredModels != nil {
				off["uncensoredModels"] = !*preferences.UncensoredModels
			}
			if i.changed("preferences", strconv.FormatInt(owner, 10), rowHash(off)) {
				if err := i.importPreferences(ctx, owner, off); err != nil {
					return err
				}
			}
		}
		own := store.Preferences{GalleryWork: preferences.GalleryWork, TileCaptions: preferences.TileCaptions}
		if !own.Valid() {
			i.mismatch("invalid gallery work preference", name)
			own.GalleryWork = nil
		}
		if !i.dry && own != (store.Preferences{}) &&
			i.changed("account-preferences", strconv.FormatInt(owner, 10), rowHash(own)) {
			if _, err := i.db.PatchPreferences(ctx, owner, own); err != nil {
				return err
			}
		}
		// Appearance has its own hash so mapping it leaves Studio's edits to the other preferences.
		if legacy := preferences.Appearance; legacy != nil {
			appearance := store.Appearance{Accent: legacy.Colour, ColourScheme: legacy.ColourScheme, Corners: legacy.Rounding,
				Layout: legacy.Layout, Motion: legacy.Motion, Theme: legacy.Background}
			if !appearance.Valid() {
				i.mismatch("invalid appearance preference", name)
			} else if !i.dry && appearance != (store.Appearance{}) &&
				i.changed("account-appearance", strconv.FormatInt(owner, 10), rowHash(appearance)) {
				if _, err := i.db.PatchPreferences(ctx, owner, store.Preferences{Appearance: &appearance}); err != nil {
					return err
				}
			}
		}
		var pages []civitai.LegacyPage
		for _, page := range preferences.CivitaiBookmarks {
			if !page.Valid() {
				i.mismatch("invalid Civitai page", name+": "+page.ID)
			} else if !i.dry && i.changed("civitai-page", fmt.Sprintf("%d:%s", owner, page.ID), rowHash(page.Name, page.Path)) {
				pages = append(pages, page)
			}
		}
		if len(pages) > 0 {
			if err := civitai.ImportPages(ctx, i.db, owner, pages); err != nil {
				return err
			}
		}
		var feeds []reddit.LegacyFeed
		for _, feed := range preferences.RedlibFeeds {
			if !feed.Valid() {
				i.mismatch("invalid Redlib feed", name+": "+feed.ID)
			} else if !i.dry && i.changed("reddit-feed", fmt.Sprintf("%d:%s", owner, feed.ID), rowHash(feed.Name, feed.Path)) {
				feeds = append(feeds, feed)
			}
		}
		if len(feeds) > 0 {
			if err := reddit.ImportFeeds(ctx, i.db, owner, feeds); err != nil {
				return err
			}
		}
		for _, view := range preferences.GalleryViews {
			if view.ID == "" || strings.TrimSpace(view.Name) == "" {
				i.mismatch("invalid saved view", name)
				continue
			}
			i.stats.Views++
			if i.dry {
				continue
			}
			var filter struct {
				store.GalleryFilter
				Legacy     json.RawMessage `json:"legacy"`
				LegacySort string          `json:"legacySort"`
			}
			filter.Search = view.Search
			filter.Legacy, filter.LegacySort = view.Filters, view.Sort
			if view.Sort == "oldest" || view.Sort == "newest" || view.Sort == "liked" || view.Sort == "disliked" {
				filter.Sort = view.Sort
			}
			var old struct {
				Models     []string `json:"model"`
				LoRAs      []string `json:"lora"`
				Tags       []string `json:"tag"`
				Sizes      []string `json:"size"`
				Aspects    []string `json:"aspect"`
				Origins    []string `json:"origin"`
				Comparison string
				Rating     string
				Viewed     string
				Kind       string
			}
			_ = json.Unmarshal(view.Filters, &old)
			// Legacy filtered by the profile a run used, which Studio's media name by its model.
			for _, model := range old.Models {
				if model = i.model(model); !slices.Contains(filter.Models, model) {
					filter.Models = append(filter.Models, model)
				}
			}
			filter.LoRAs, filter.Tags = old.LoRAs, old.Tags
			filter.Sizes, filter.Aspects = old.Sizes, old.Aspects
			// Legacy's chat was LibreChat over MCP, and Neither is Studio's composer.
			for _, origin := range old.Origins {
				if origin = map[string]string{"chat": "mcp", "dream": "dream", "other": "composer"}[origin]; origin != "" {
					filter.Origins = append(filter.Origins, origin)
				}
			}
			filter.Kind = old.Kind
			if old.Comparison == "compared" || old.Comparison == "standalone" {
				filter.Comparison = old.Comparison
			}
			if old.Viewed == "viewed" || old.Viewed == "unviewed" {
				viewed := old.Viewed == "viewed"
				filter.Viewed = &viewed
			}
			if old.Rating == "liked" {
				filter.Verdict = "like"
			}
			if old.Rating == "disliked" {
				filter.Verdict = "dislike"
			}
			if old.Rating == "unrated" {
				filter.Verdict = "neutral"
			}
			data, err := json.Marshal(filter)
			if err != nil {
				return err
			}
			// Legacy's gallery left disliked items out unless a view showed only them or sorted them first.
			// The flag has its own hash, so applying it leaves Studio's edits to the rest of the view.
			filter.ExcludeDisliked = old.Rating != "disliked" && view.Sort != "disliked"
			full, err := json.Marshal(filter)
			if err != nil {
				return err
			}
			id := "legacy:" + view.ID
			key := fmt.Sprintf("%d:%s", owner, id)
			i.views = append(i.views, [2]any{owner, id})
			if i.changed("view", key, rowHash(view.Name, string(data))) {
				if err := i.db.PutView(ctx, owner, store.View{ID: id, Name: view.Name, Filters: full}); err != nil {
					return err
				}
			}
			if i.changed("view-disliked", key, rowHash(filter.ExcludeDisliked)) {
				if err := i.db.ExcludeDisliked(ctx, owner, id, filter.ExcludeDisliked); err != nil {
					return err
				}
			}
		}
	}
	return rows.Err()
}
