package gallery

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Actions are what a person reads and changes in their gallery. The app's routes and the tools Chat
// and MCP offer both call them, so each only reads its caller's words and shapes the answer. A
// request they refuse fails with a Refusal, items.ErrDetails or items.ErrIssue, and one for a record
// the account doesn't have with sql.ErrNoRows.
type Actions struct {
	DB      *store.Store
	Files   *media.Files
	Publish func(account int64, event string, payload any) error
	// Models finds items that look alike; nil without gallery models.
	Models *Service
	// Families reads the model families known now.
	Families func(context.Context) Families
	// Discarded narrows a filter to what Dream's deck discarded; nil while Dream is off.
	Discarded func(ctx context.Context, account int64, f *listing.GalleryFilter) error
	// Compare reports whether the Compare plugin, which comparison filters need, is on.
	Compare bool
}

// Families are the model families a filter names and Facets counts, as Library reads them.
type Families interface {
	Apply(*listing.GalleryFilter)
	Distinct(families, chosen []string) []string
	Family(model string) string
	Label(family string) string
}

// Refusal is a request the gallery refuses, in the words the app's routes answer. A tool gives its
// own words where a model needs to hear which argument to change.
type Refusal string

func (r Refusal) Error() string { return string(r) }

const (
	ErrBulk            Refusal = "Choose a bulk action"
	ErrCollection      Refusal = "Provide a collection name and up to 100 unique media IDs"
	ErrCursor          Refusal = "Invalid cursor"
	ErrDay             Refusal = "Give dates as YYYY-MM-DD"
	ErrEdit            Refusal = "Unknown video edit"
	ErrFilter          Refusal = "Invalid gallery filter"
	ErrKind            Refusal = "Choose image, video or audio"
	ErrNoDiscards      Refusal = "Discards need Dream"
	ErrNoSimilar       Refusal = "Similar needs a gallery embedding model"
	ErrNoUpscale       Refusal = "This item has no upscale; upscale makes one"
	ErrNotImage        Refusal = "Choose an image as a reference"
	ErrNotVideo        Refusal = "Choose an available video"
	ErrNothingSelected Refusal = "Nothing matches the selection"
	ErrOpens           Refusal = "Save only filters the gallery can open"
	ErrReview          Refusal = "Supply a valid review state"
	ErrSelection       Refusal = "Choose up to 100 unique media IDs"
	ErrSetNotes        Refusal = "Keep the set notes within their length limit"
	ErrSetTitle        Refusal = "Keep the set title within its length limit"
	ErrShow            Refusal = "Choose original or upscale"
	ErrStrictness      Refusal = "Choose a strictness of close, similar or loose"
	ErrTimeline        Refusal = "Choose a gallery filter sorted by date, a time zone and a day, month or year period"
	ErrTooManySimilar  Refusal = "Too many items to find similar ones to"
	ErrVerdict         Refusal = "Choose star, hide or neutral"
	ErrView            Refusal = "Provide a view name and valid filters"
	ErrViewID          Refusal = "Invalid view ID"
)

// published is an item a change left as it is now, told to the account's open pages unless it failed.
func (a Actions) published(event events.Kind[items.Media], account int64, item items.Media, err error) (items.Media, error) {
	if err == nil {
		event.Publish(a.Publish, account, item)
	}
	return item, err
}

// Item is one item whole: its record with its timing, prompt history and file.
func (a Actions) Item(ctx context.Context, account, id int64) (items.Media, error) {
	item, err := a.DB.Items.Media(ctx, account, id)
	if err != nil {
		return item, err
	}
	if item.Timing, err = a.DB.Items.MediaTiming(ctx, account, id); err != nil {
		return item, err
	}
	if item.History, err = a.DB.Items.MediaPromptHistory(ctx, account, id); err != nil {
		return item, err
	}
	item.History = prompthistory.Shown(ctx, a.DB.Models, item.History)
	item.FileName, item.FileSize = media.FileName(item), a.Files.OriginalSize(item)
	if item.Kind == "video" {
		// A file ffprobe can't read goes without its frame rate.
		item.FrameRate, _ = a.Files.FrameRate(ctx, item)
	}
	return item, nil
}

// Shown is an item, or with show "original" or "upscale" that copy in its place.
func (a Actions) Shown(ctx context.Context, account, id int64, show string) (items.Media, error) {
	if show != "" && show != "original" && show != "upscale" {
		return items.Media{}, ErrShow
	}
	item, err := a.DB.Items.Media(ctx, account, id)
	switch {
	case err != nil:
	case show == "upscale" && item.Action != "upscale":
		if item.UpscaleID == nil {
			return items.Media{}, ErrNoUpscale
		}
		return a.DB.Items.Media(ctx, account, *item.UpscaleID)
	case show == "original":
		for err == nil && item.Action == "upscale" && item.ParentID != nil {
			item, err = a.DB.Items.Media(ctx, account, *item.ParentID)
		}
	}
	return item, err
}

// Names are the records an account's items are named by.
type Names struct {
	Collections []listing.Collection
	Characters  []characters.Character
}

// Names reads what Detail names an item's places by.
func (a Actions) Names(ctx context.Context, account int64) (names Names, err error) {
	if names.Collections, err = a.DB.Listing.Collections(ctx, account); err != nil {
		return names, err
	}
	names.Characters, err = a.DB.Characters.All(ctx, account)
	return names, err
}

// Detail is an item with the names of the collections it is in and the saved characters it shows,
// and how its prompt came to be.
type Detail struct {
	Media       items.Media
	Collections []string
	Characters  []string
	History     provenance.PromptHistory
}

// Detail is an item as Shown gives it, with where it stands in the gallery.
func (a Actions) Detail(ctx context.Context, account int64, names Names, id int64, show string) (Detail, error) {
	d := Detail{Collections: []string{}, Characters: []string{}}
	var err error
	if d.Media, err = a.Shown(ctx, account, id, show); err != nil {
		return d, err
	}
	held, err := a.DB.Listing.CollectionsHolding(ctx, account, []int64{d.Media.ID})
	if err != nil {
		return d, err
	}
	for _, c := range names.Collections {
		if slices.Contains(held, c.ID) {
			d.Collections = append(d.Collections, c.Name)
		}
	}
	for _, c := range names.Characters {
		if slices.Contains(d.Media.Characters, c.ID) {
			d.Characters = append(d.Characters, c.Name)
		}
	}
	d.History, err = a.DB.Items.MediaPromptHistory(ctx, account, d.Media.ID)
	return d, err
}

// Lineage is what an item came from and led to: its versions, what took it as a reference and its
// upscaled copies.
type Lineage struct {
	Versions, ReferencedBy []items.Media
	Upscales               []items.Upscale
}

// Lineage reads an item's lineage.
func (a Actions) Lineage(ctx context.Context, account, id int64) (l Lineage, err error) {
	if l.Versions, err = a.Versions(ctx, account, id); err != nil {
		return l, err
	}
	if l.ReferencedBy, err = a.DB.Items.Derived(ctx, account, id); err != nil {
		return l, err
	}
	l.Upscales, err = a.Upscales(ctx, account, id)
	return l, err
}

// Versions lists an item's lineage, oldest first.
func (a Actions) Versions(ctx context.Context, account, id int64) ([]items.Media, error) {
	if _, err := a.DB.Items.Media(ctx, account, id); err != nil {
		return nil, err
	}
	return a.DB.Items.Versions(ctx, account, id)
}

// Upscales lists an item's upscaled copies, newest first, each upscaler named as its card would be.
func (a Actions) Upscales(ctx context.Context, account, id int64) ([]items.Upscale, error) {
	upscales, err := a.DB.Items.Upscales(ctx, account, id)
	if err != nil || len(upscales) == 0 {
		return upscales, err
	}
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	for i, u := range upscales {
		if u.ModelName == "" && u.Model != "" {
			upscales[i].ModelName = nameOf(u.Model)
		}
	}
	return upscales, nil
}

// Rate gives an item a verdict of star, hide or neutral, or undoes its last with a nil one. It also
// answers the verdict the item had.
func (a Actions) Rate(ctx context.Context, account accounts.Account, id int64, verdict *string) (items.Media, string, error) {
	if verdict != nil && !slices.Contains([]string{"star", "hide", "neutral"}, *verdict) {
		return items.Media{}, "", ErrVerdict
	}
	item, was, err := a.DB.Items.Rate(ctx, account.ID, id, verdict)
	if err == nil {
		items.MediaVerdict.Publish(a.Publish, account.ID, item)
	}
	return item, was, err
}

// rateAll is Rate for several items in one write.
func (a Actions) rateAll(ctx context.Context, account accounts.Account, ids []int64, verdict string) ([]items.Rated, error) {
	results, err := a.DB.Items.RateAll(ctx, account.ID, ids, verdict)
	if err != nil {
		return nil, err
	}
	for _, r := range results {
		if r.Err == nil {
			items.MediaVerdict.Publish(a.Publish, account.ID, r.Item)
		}
	}
	return results, nil
}

// Report records what is wrong with an item, which Taste and Dream read as a signal.
func (a Actions) Report(ctx context.Context, account, id int64, issue string) (items.Media, error) {
	issue, err := items.CleanIssue(issue)
	if err != nil {
		return items.Media{}, err
	}
	item, err := a.DB.Items.ReportMedia(ctx, account, id, issue)
	return a.published(items.MediaMarked, account, item, err)
}

// Edit changes an item's title and notes, leaving a nil one as it is.
func (a Actions) Edit(ctx context.Context, account, id int64, title, notes *string) (items.Media, error) {
	if err := items.CheckDetails(title, notes); err != nil {
		return items.Media{}, err
	}
	item, err := a.DB.Items.EditMedia(ctx, account, id, title, notes)
	return a.published(items.MediaUpdated, account, item, err)
}

// Mark marks an item viewed or not, and its review as pending or reviewed.
func (a Actions) Mark(ctx context.Context, account, id int64, marks items.MediaMarks) (items.Media, error) {
	if marks.Review != nil && *marks.Review != "pending" && *marks.Review != "reviewed" {
		return items.Media{}, ErrReview
	}
	item, err := a.DB.Items.MarkMedia(ctx, account, id, marks)
	return a.published(items.MediaMarked, account, item, err)
}

// ShowUpscale shows one of an item's upscaled copies in its place, or the original with a nil one.
func (a Actions) ShowUpscale(ctx context.Context, account, id int64, upscale *int64) (items.Media, error) {
	item, err := a.DB.Items.ShowUpscale(ctx, account, id, upscale)
	return a.published(items.MediaUpdated, account, item, err)
}

// AddReference keeps an image among the account's saved references.
func (a Actions) AddReference(ctx context.Context, account, id int64) (items.Media, error) {
	item, err := a.DB.Items.AddReference(ctx, account, id)
	if errors.Is(err, items.ErrNotImage) {
		return items.Media{}, ErrNotImage
	}
	return a.published(items.ReferenceSaved, account, item, err)
}

// EditVideo saves an edited copy of a video.
func (a Actions) EditVideo(ctx context.Context, account, id int64, edit string) (items.Media, error) {
	if !slices.Contains(media.Edits, edit) {
		return items.Media{}, ErrEdit
	}
	item, err := a.DB.Items.Media(ctx, account, id)
	if err != nil {
		return items.Media{}, err
	}
	if item.Kind != "video" {
		return items.Media{}, ErrNotVideo
	}
	return a.Files.EditVideo(ctx, item, edit)
}

// FrameSource is the video a frame at a position in seconds is read from. It fails with
// media.ErrFramePosition for no such position, or media.ErrNoVideo where the item has no such frame.
func (a Actions) FrameSource(ctx context.Context, account, id int64, at float64) (items.Media, error) {
	if err := media.CheckFrame(items.Media{Kind: "video"}, at); err != nil {
		return items.Media{}, err
	}
	item, err := a.DB.Items.Media(ctx, account, id)
	if err != nil {
		return items.Media{}, err
	}
	return item, media.CheckFrame(item, at)
}

// SaveFrame saves a video's frame at a position in seconds, or its last with a nil one, as an image.
func (a Actions) SaveFrame(ctx context.Context, account, id int64, at *float64) (items.Media, error) {
	// A position before the start reads the last frame.
	position, check := -1.0, 0.0
	if at != nil {
		position, check = *at, *at
	}
	item, err := a.FrameSource(ctx, account, id, check)
	if err != nil {
		return items.Media{}, err
	}
	return a.Files.SaveFrame(ctx, item, position)
}

// BulkActions are what Bulk does to a selection.
var BulkActions = []string{"delete", "star", "hide", "neutral", "reference", "unviewed", "viewed"}

// Changed is what a bulk action came to for one item.
type Changed struct {
	ID    int64
	Error string
	// Was is the verdict a rated item had, which Undo gives back.
	Was string
}

// Bulk does one of BulkActions to each item, reporting one's failure beside the others' results.
func (a Actions) Bulk(ctx context.Context, account accounts.Account, ids []int64, action string) ([]Changed, error) {
	if !slices.Contains(BulkActions, action) {
		return nil, ErrBulk
	}
	if action == "viewed" || action == "unviewed" {
		return a.markViewed(ctx, account.ID, ids, action == "viewed")
	}
	results := make([]Changed, 0, len(ids))
	for batch := range slices.Chunk(ids, bulkBatch) {
		results = append(results, a.bulk(ctx, account, batch, action)...)
	}
	return results, nil
}

// bulkBatch is how many items one write changes, so a large selection never holds the database long.
const bulkBatch = 25

// bulk does a batch of a bulk action. Where the batch's one write fails, each item is tried by itself,
// so one can't keep the rest.
func (a Actions) bulk(ctx context.Context, account accounts.Account, ids []int64, action string) []Changed {
	results := make([]Changed, len(ids))
	for i, id := range ids {
		results[i].ID = id
	}
	switch action {
	case "delete":
		failed := a.Files.DeleteAll(ctx, account.ID, ids)
		for i, id := range ids {
			// One already gone, such as an upscaled copy whose item went first, is deleted.
			if err := failed[id]; !errors.Is(err, sql.ErrNoRows) {
				results[i].fail(err)
			}
		}
	case "star", "hide", "neutral":
		rated, err := a.rateAll(ctx, account, ids, action)
		for i, id := range ids {
			if err != nil {
				_, was, err := a.Rate(ctx, account, id, &action)
				results[i].Was = was
				results[i].fail(err)
				continue
			}
			results[i].Was = rated[i].Was
			results[i].fail(rated[i].Err)
		}
	case "reference":
		saved, err := a.DB.Items.AddReferences(ctx, account.ID, ids)
		for i, id := range ids {
			if item, ok := saved[id]; err == nil && ok {
				items.ReferenceSaved.Publish(a.Publish, account.ID, item)
				continue
			}
			// By itself, it says why it isn't saved.
			_, err := a.AddReference(ctx, account.ID, id)
			results[i].fail(err)
		}
	}
	return results
}

// fail says in words what went wrong with an item, where something did.
func (c *Changed) fail(err error) {
	if refused, ok := errors.AsType[Refusal](err); ok {
		c.Error = refused.Error()
	} else if errors.Is(err, sql.ErrNoRows) {
		c.Error = notFound
	} else if err != nil {
		c.Error = "Studio could not update this item"
	}
}

const notFound = "Item not found"

// markViewed marks every item viewed, or not, in one write.
func (a Actions) markViewed(ctx context.Context, account int64, ids []int64, viewed bool) ([]Changed, error) {
	updated, err := a.DB.Items.MarkViewed(ctx, account, ids, viewed)
	if err != nil {
		return nil, err
	}
	if len(updated) > 0 {
		event := items.GalleryViewed
		if !viewed {
			event = items.GalleryUnviewed
		}
		event.Publish(a.Publish, account, events.IDs{IDs: updated})
	}
	done := make(map[int64]bool, len(updated))
	for _, id := range updated {
		done[id] = true
	}
	results := make([]Changed, 0, len(ids))
	for _, id := range ids {
		item := Changed{ID: id}
		if !done[id] {
			item.Error = notFound
		}
		results = append(results, item)
	}
	return results, nil
}
