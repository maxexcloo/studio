package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

func (s Services) managementTools() map[string]Tool {
	empty := schemaFor("", "")
	id := schemaFor(`"id":{"type":"integer"}`, `"id"`)
	return map[string]Tool{
		"list_jobs":  {Description: "List recent jobs with their status and progress.", InputSchema: empty, Call: s.listJobs},
		"cancel_job": {Mutates: true, Description: "Cancel one of your generation jobs.", InputSchema: id, Call: s.cancelJob},
		"retry_job":  {Generates: true, Mutates: true, Description: "Submit a fresh attempt of a failed or cancelled job.", InputSchema: id, Call: s.retryJob},
		"control_queue": {Mutates: true, Description: "Pause or resume waiting jobs, cancel waiting jobs or clear failed jobs.", InputSchema: schemaFor(
			`"action":{"enum":["pause","resume","cancel_waiting","clear_failed"]}`, `"action"`), Call: s.controlJobs},
		"list_models": {Description: "List the Radiance models available to this account.", InputSchema: empty, Call: s.listModels},
		"list_sets":   {Description: "List collections of results from the same generation.", InputSchema: empty, Call: s.listSets},
		"review_media": {Mutates: true, Description: "Review one gallery item or record an issue with it.", InputSchema: schemaFor(
			`"id":{"type":"integer"},"review":{"enum":["pending","reviewed","reported"]},"note":{"type":"string"}`, `"id","review"`), Call: s.reviewMedia},
		"export_media": {Description: "Export up to 50 of your gallery items.", InputSchema: schemaFor(
			`"ids":{"type":"array","maxItems":50,"items":{"type":"integer"}}`, `"ids"`), Call: s.exportTool},
		"list_accounts":      {Description: "Read users, group grants and default access policy as a Studio administrator.", InputSchema: empty, Call: s.accountTool},
		"list_gallery_views": {Description: "List your saved gallery filters.", InputSchema: empty, Call: s.listViews},
		"read_preferences":   {Description: "Read your Studio preferences.", InputSchema: empty, Call: s.readPreferences},
	}
}

func (s Services) listJobs(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.ListJobs(ctx, a.ID, math.MaxInt64, 25)
}

func (s Services) cancelJob(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	id, err := parseID(raw)
	if err != nil {
		return nil, err
	}
	return s.Queue.Cancel(ctx, a.ID, id)
}

func (s Services) retryJob(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	id, err := parseID(raw)
	if err != nil {
		return nil, err
	}
	return s.Queue.Retry(ctx, a, id)
}

func (s Services) controlJobs(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ Action string }
	if json.Unmarshal(raw, &args) != nil {
		return nil, ErrToolArguments
	}
	switch args.Action {
	case "pause", "resume":
		return s.Queue.Pause(ctx, a.ID, args.Action == "pause")
	case "cancel_waiting":
		return s.Queue.CancelWaiting(ctx, a.ID)
	case "clear_failed":
		n, err := s.Store.ArchiveFailed(ctx, a.ID)
		if err == nil {
			s.PublishCore(a.ID, "queue.cleared", map[string]int64{"cleared": n})
		}
		return map[string]int64{"cleared": n}, err
	}
	return nil, ErrToolArguments
}

func (s Services) listModels(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Radiance.Catalogue(ctx, s.Store, a)
}

func (s Services) listSets(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Sets(ctx, a.ID, "", 50)
}

func (s Services) reviewMedia(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID     int64
		Review string
		Note   *string
	}
	if json.Unmarshal(raw, &args) != nil || args.ID <= 0 ||
		!slices.Contains([]string{"pending", "reviewed", "reported"}, args.Review) || args.Note != nil && len(*args.Note) > 4096 {
		return nil, ErrToolArguments
	}
	item, err := s.Store.MarkMedia(ctx, a.ID, args.ID, store.MediaMarks{Review: &args.Review, ReviewNote: args.Note})
	if err == nil {
		s.PublishCore(a.ID, "media.marked", item)
	}
	return item, err
}

func (s Services) exportTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ IDs []int64 }
	if json.Unmarshal(raw, &args) != nil || len(args.IDs) < 1 || len(args.IDs) > 50 {
		return nil, ErrToolArguments
	}
	links := make([]any, 0, len(args.IDs))
	ids := make([]string, 0, len(args.IDs))
	seen := map[int64]bool{}
	for _, id := range args.IDs {
		if id <= 0 || seen[id] {
			return nil, ErrToolArguments
		}
		seen[id] = true
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			return nil, err
		}
		if item.DeletedAt != nil || item.Hidden {
			return nil, errors.New("media is unavailable")
		}
		links = append(links, mediaResult(item))
		ids = append(ids, strconv.FormatInt(id, 10))
	}
	return map[string]any{"items": links, "archive": fmt.Sprintf("/api/gallery/export?ids=%s", url.QueryEscape(strings.Join(ids, ",")))}, nil
}

func (s Services) accountTool(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Admin(ctx, a.ID)
}

func (s Services) listViews(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Views(ctx, a.ID)
}

func (s Services) readPreferences(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Preferences(ctx, a.ID)
}
