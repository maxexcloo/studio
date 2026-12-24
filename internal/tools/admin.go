package tools

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/plugin"
	"log/slog"
	"strconv"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

var workSchema = `"imageModel":{"type":"string","description":"Default image model ID; empty leaves the choice to the client."},
"videoModel":{"type":"string","description":"Default video model ID."},
"textModel":{"type":"string","description":"Default text model ID for prompt writing."},
"imageCount":{"type":"integer","minimum":0,"maximum":` + strconv.Itoa(store.MaxImageCount) + `,"description":"Starting image count; 0 means one."},
"videoSeconds":{"enum":[0,5,8,10,15],"description":"Starting video length; 0 keeps each model's own."}`

func (s services) adminTools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"maintenance": {Title: "Maintenance", Admin: true, Mutates: true, Call: s.maintenance, InputSchema: plugin.Schema(`
"action":{"enum":["status","pause_service","resume_service","stop_service","resume_model","describe_gallery"],"description":"status reads schema versions, unfinished work, failed work by account and paused models (the default); pause_service, resume_service and stop_service hold, free or stop a Radiance service's work; resume_model frees a model paused after failures; describe_gallery starts captioning and indexing the gallery."},
"service":{"enum":["image","video"],"description":"The service, by the kind it makes."},
"model":{"type":"string","description":"resume_model: the paused model."}`, ""),
			Description: "Read Studio's health and unfinished work, or, only when asked, pause, resume or stop a Radiance service, resume a paused model or start describing the gallery."},
		"clear_failed_items": {Title: "Clear Failed Items", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.clearFailedItems,
			InputSchema: plugin.Schema(`"account":{"type":"integer","description":"Only this account; omit for every account."}`, ""),
			Description: "Clear failed and stopped work from the queue for one account or everyone. Only when the user asks."},
		"unfinished_items": {Title: "Unfinished Items", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.unfinishedItems,
			InputSchema: plugin.Schema(`"action":{"enum":["list","stop","retry","clear"],"description":"list every account's unfinished, failed and stopped jobs; stop ends unfinished ones; retry runs failed or stopped ones again; clear takes those out of the queue. Defaults to list."},
"ids":{"type":"array","items":{"type":"integer"},"maxItems":500,"description":"Job IDs from list to act on."}`, ""),
			Description: "List, stop, retry or clear any account's unfinished, failed and stopped work. Act only when the user asks."},
		"settings": {Title: "Settings", Admin: true, Call: s.settings, InputSchema: plugin.Schema("", ""),
			Description: "Read Studio's deployment settings and its defaults: each kind's default model and the starting video length."},
		"set_settings": {Title: "Change Settings", Admin: true, Mutates: true, Call: s.setSettings, InputSchema: plugin.Schema(workSchema+`,
"version":{"type":"integer","minimum":0,"description":"The version settings returned."}`, `"version"`),
			Description: "Change Studio's defaults for everyone. Read settings first; fields not given keep their value."},
	}
}

func (s services) maintenance(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action  string `json:"action"`
		Service string `json:"service"`
		Model   string `json:"model"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "", "status":
	case "pause_service", "resume_service", "stop_service":
		if args.Service != "image" && args.Service != "video" {
			return nil, invalid("choose the image or video service")
		}
		if args.Action == "stop_service" {
			return s.Queue.StopService(ctx, args.Service)
		}
		paused := args.Action == "pause_service"
		return map[string]bool{"paused": paused}, s.Queue.PauseService(ctx, args.Service, paused)
	case "resume_model":
		if err := s.Queue.ResumeModel(ctx, args.Model); err != nil {
			return nil, err
		}
		return map[string]any{"paused": s.Queue.Paused()}, nil
	case "describe_gallery":
		if !s.Gallery.Configured() {
			return nil, plugin.ToolError{Message: "Gallery descriptions need a vision or embedding model"}
		}
		return s.Gallery.CatchUp(ctx)
	default:
		return nil, plugin.Choose([]string{"status", "pause_service", "resume_service", "stop_service", "resume_model", "describe_gallery"})
	}
	versions, err := s.Store.SchemaVersions(ctx)
	if err != nil {
		return nil, err
	}
	unfinished, err := s.Store.UnfinishedCount(ctx)
	if err != nil {
		return nil, err
	}
	failed, err := s.Store.FailedCounts(ctx, a.ID)
	return map[string]any{"schema": versions, "unfinished": unfinished, "failedByAccount": failed, "pausedModels": s.Queue.Paused()}, err
}

func (s services) clearFailedItems(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Account *int64 `json:"account"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	cleared, err := s.Store.ClearFailed(ctx, a.ID, args.Account)
	if err != nil {
		return nil, err
	}
	for account, n := range cleared {
		s.PublishCore(account, "queue.cleared", map[string]int64{"cleared": n})
	}
	return map[string]any{"clearedByAccount": cleared}, nil
}

func (s services) unfinishedItems(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string  `json:"action"`
		IDs    []int64 `json:"ids"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Action == "" || args.Action == "list" {
		return s.Store.OpenJobs(ctx, a.ID)
	}
	jobs, err := s.Queue.Maintain(ctx, a.ID, args.Action, args.IDs)
	if errors.Is(err, queue.ErrMaintainAction) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	return jobs, err
}

func (s services) settings(ctx context.Context, _ store.Account, raw json.RawMessage) (any, error) {
	if err := plugin.Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	work, version, err := s.Store.Work(ctx)
	return map[string]any{"publicUrl": s.PublicURL, "work": work, "version": version}, err
}

func (s services) setSettings(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		store.WorkDefaults
		Version *int64 `json:"version"`
	}
	var err error
	if args.WorkDefaults, _, err = s.Store.Work(ctx); err != nil {
		return nil, err
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Version == nil {
		return nil, plugin.ToolError{Message: "Pass the version settings returned"}
	}
	work := args.WorkDefaults
	if !work.Valid() {
		return nil, plugin.ToolError{Message: store.ErrWorkDefaults.Error()}
	}
	err = s.Store.SaveSetting(ctx, a.ID, "work", work, args.Version)
	if errors.Is(err, store.ErrStale) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return nil, err
	}
	saved := store.SavedWork{Work: work, Version: *args.Version + 1}
	recipients, err := s.Store.AccessRecipients(ctx, 0, "*")
	if err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	for _, id := range recipients {
		s.PublishCore(id, "settings.work", saved)
	}
	return saved, nil
}
