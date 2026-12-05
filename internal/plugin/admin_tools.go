package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

const workSchema = `"imageModel":{"type":"string","description":"Default image model ID; empty leaves the choice to the client."},
"videoModel":{"type":"string","description":"Default video model ID."},
"editModel":{"type":"string","description":"Default model for image edits."},
"textModel":{"type":"string","description":"Default chat model for prompt writing."},
"dreamImageBackend":{"enum":["radiance","cloud"],"description":"Where Dream makes images."},
"dreamVideoBackend":{"enum":["radiance","cloud"],"description":"Where Dream makes videos."},
"videoSeconds":{"enum":[0,5,8,10,15],"description":"Starting video length; 0 keeps each model's own."}`

func (s Services) adminTools() map[string]Tool {
	return map[string]Tool{
		"import": {Title: "Import", Mutates: true, Call: s.importURL, InputSchema: Schema(
			`"url":{"type":"string","description":"A public link to an image or video, such as a Reddit post's media."}`, `"url"`),
			Description: "Save an image or video from a public link into the user's gallery as an import. Model and LoRA files can't be installed from here yet."},
		"maintenance": {Title: "Maintenance", Admin: true, Call: s.maintenance, InputSchema: Schema("", ""),
			Description: "Read Studio's schema versions, how much work is unfinished and each account's failed and cancelled work."},
		"clear_failed_items": {Title: "Clear Failed Items", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.clearFailedItems,
			InputSchema: Schema(`"account":{"type":"integer","description":"Only this account; omit for every account."}`, ""),
			Description: "Clear failed and cancelled work from the queue for one account or everyone. Only when asked."},
		"settings": {Title: "Settings", Admin: true, Call: s.settings, InputSchema: Schema("", ""),
			Description: "Read Studio's deployment settings and Where Work Runs: each kind's default model, where Dream runs and the starting video length."},
		"set_settings": {Title: "Change Settings", Admin: true, Mutates: true, Call: s.setSettings, InputSchema: Schema(workSchema, ""),
			Description: "Change Where Work Runs for everyone. Read settings first; fields not given keep their value."},
	}
}

func (s Services) importURL(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		URL string `json:"url"`
	}
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	item, err := s.Media.ImportURL(ctx, a.ID, args.URL)
	var refused media.ImportError
	if errors.As(err, &refused) {
		return nil, ToolError{refused.Message}
	}
	return MediaLinks(item), err
}

func (s Services) maintenance(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if err := Arguments(raw, &struct{}{}); err != nil {
		return nil, err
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
	return map[string]any{"schema": versions, "unfinished": unfinished, "failedByAccount": failed}, err
}

func (s Services) clearFailedItems(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Account *int64 `json:"account"`
	}
	if err := Arguments(raw, &args); err != nil {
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

func (s Services) settings(ctx context.Context, _ store.Account, raw json.RawMessage) (any, error) {
	if err := Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	work, err := s.Store.Work(ctx)
	return map[string]any{"publicUrl": s.PublicURL, "work": work}, err
}

func (s Services) setSettings(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	work, err := s.Store.Work(ctx)
	if err != nil {
		return nil, err
	}
	if err := Arguments(raw, &work); err != nil {
		return nil, err
	}
	if !work.Valid() {
		return nil, ToolError{store.ErrWorkDefaults.Error()}
	}
	if err := s.Store.SaveSetting(ctx, a.ID, "work", work); err != nil {
		return nil, err
	}
	recipients, err := s.Store.AccessRecipients(ctx, 0, "*")
	if err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	for _, id := range recipients {
		s.PublishCore(id, "settings.work", map[string]any{"accountId": 0, "groupId": "*"})
	}
	return map[string]any{"work": work}, nil
}
