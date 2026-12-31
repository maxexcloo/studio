// Package gallery is finding, marking and organising what a person has made: the gallery's filters and pages, an
// item's rating, notes, versions and upscales, sets, collections and saved views, as routes for the web app and
// as tools for Chat and MCP. Both read a request, call internal/gallery's Actions and put its answer, or
// refusal, in their own form. A new filter is a field of FilterQuery for the app and of searchArgs for a model.
//
// An item's own bytes, in or out, are mediafiles', and making anything new of one is generate's.
package gallery

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/items"
)

// API is the gallery part of Studio's API.
type API struct {
	DB      *store.Store
	Media   *media.Files
	Actions gallery.Actions
}

// Actions are the gallery's reads and changes, for its routes and tools alike: on says what they work with and
// whether Compare is on, client finds the model families, and dream is nil while Dream is off.
func Actions(on gallery.Actions, client *radiance.Client, dream domains.Dream) gallery.Actions {
	on.Families = func(ctx context.Context) gallery.Families { return modelrecords.LoadFamilies(ctx, client, on.DB) }
	if dream != nil {
		on.Discarded = dream.Discarded
	}
	return on
}

// Routes are the gallery's, by item, then by set, page, view and collection.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/media", Handler: plugin.Handle(a.listMedia)},
		{Pattern: "GET /api/media/{id}", Handler: plugin.Handle(a.getMedia)},
		{Pattern: "DELETE /api/media/{id}", Handler: plugin.Handle(a.deleteMedia)},
		{Pattern: "PATCH /api/media/{id}", Handler: plugin.Handle(a.editMedia)},
		{Pattern: "PUT /api/media/{id}/verdict", Handler: plugin.Handle(a.rate)},
		{Pattern: "PUT /api/media/{id}/upscale", Handler: plugin.Handle(a.showUpscale)},
		{Pattern: "DELETE /api/media/{id}/verdict", Handler: plugin.Handle(a.undoVerdict)},
		{Pattern: "POST /api/media/{id}/report", Handler: plugin.Handle(a.report)},
		{Pattern: "GET /api/media/{id}/derived", Handler: plugin.Handle(a.derived)},
		{Pattern: "GET /api/media/{id}/versions", Handler: plugin.Handle(a.versions)},
		{Pattern: "GET /api/media/{id}/upscales", Handler: plugin.Handle(a.upscales)},
		{Pattern: "PATCH /api/media/{id}/marks", Handler: plugin.Handle(a.markMedia)},
		{Pattern: "POST /api/media/bulk", Handler: plugin.Handle(a.bulkMedia)},
		{Pattern: "GET /api/sets", Handler: plugin.Handle(a.listSets)},
		{Pattern: "PUT /api/sets/{set}", Handler: plugin.Handle(a.updateSet)},
		{Pattern: "GET /api/gallery/timeline", Handler: plugin.Handle(a.timeline)},
		{Pattern: "GET /api/gallery/counts", Handler: plugin.Handle(a.pageCounts)},
		{Pattern: "GET /api/gallery/filters", Handler: plugin.Handle(a.facets)},
		{Pattern: "GET /api/gallery/tags", Handler: plugin.Handle(a.tags)},
		{Pattern: "GET /api/gallery/views", Handler: plugin.Handle(a.views)},
		{Pattern: "POST /api/gallery/views", Handler: plugin.HandleStatus(http.StatusCreated, a.saveView)},
		{Pattern: "PUT /api/gallery/views/{view}", Handler: plugin.Handle(a.saveView)},
		{Pattern: "DELETE /api/gallery/views/{view}", Handler: plugin.Handle(a.deleteView)},
		{Pattern: "GET /api/gallery/collections", Handler: plugin.Handle(a.collections)},
		{Pattern: "GET /api/gallery/collections/holding", Handler: plugin.Handle(a.collectionsHolding)},
		{Pattern: "POST /api/gallery/collections", Handler: plugin.Handle(a.saveCollection)},
		{Pattern: "PUT /api/gallery/collections/{collection}", Handler: plugin.Handle(a.saveCollection)},
		{Pattern: "DELETE /api/gallery/collections/{collection}", Handler: plugin.Handle(a.deleteCollection)},
		{Pattern: "POST /api/gallery/collections/{collection}/media", Handler: plugin.Handle(a.collect)},
		{Pattern: "DELETE /api/gallery/collections/{collection}/media", Handler: plugin.Handle(a.uncollect)},
	}
}

// Error answers what the gallery's actions refuse, and names a missing record as an item.
func Error(err error) error {
	switch refused, _ := errors.AsType[gallery.Refusal](err); {
	case refused == gallery.ErrNoSimilar:
		return plugin.ConflictError(refused.Error())
	case refused == gallery.ErrNotImage:
		return plugin.Refuse(http.StatusUnprocessableEntity, refused.Error())
	case refused == gallery.ErrNotVideo:
		return plugin.Refuse(http.StatusUnprocessableEntity, "Select an available video")
	case refused != "", errors.Is(err, items.ErrDetails), errors.Is(err, items.ErrIssue), errors.Is(err, media.ErrFramePosition):
		return plugin.ToolError{Message: err.Error()}
	case errors.Is(err, media.ErrFrame), errors.Is(err, media.ErrNoVideo):
		return plugin.Refuse(http.StatusUnprocessableEntity, err.Error())
	}
	return core.ItemError(err)
}
