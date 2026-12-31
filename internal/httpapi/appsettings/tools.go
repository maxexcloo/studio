package appsettings

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

type services struct{ plugin.Services }

// Tools are appsettings' tools, built on the services plugins get.
func Tools(on plugin.Services) map[string]plugin.Tool {
	s := services{on}
	return map[string]plugin.Tool{
		"settings": {Title: "Settings", Admin: true, Call: s.settings, InputSchema: plugin.Schema("", ""),
			Description: "Read Studio's starting image count and video length and Administration's settings, its models.* the model for each role: each setting's key, value, source (env, file, app or default, empty while unset), envVar, what runs while it is unset, the environment variable an off plugin still needs (missing) and whether it waits on a restart."},
		"set_settings": {Title: "Change Settings", Admin: true, Mutates: true, Asks: asksForSettings, Call: s.setSettings, InputSchema: plugin.Schema(s.workSchema()+`,
"version":{"type":"integer","minimum":0,"description":"The version settings returned; needed to change the defaults above."},
"app":{"type":"object","description":"Administration's values by key, as settings lists them; null clears one. A setting from an environment variable or read-only studio.yaml can't change."}`, ""),
			Description: "Change Studio's starting count and length or Administration's settings, such as each role's model under models.*, for everyone. Read settings first; fields not given keep their value. A changed setting marked restart applies once maintenance restarts Studio, which waits for the user to ask."},
	}
}

func (s services) workSchema() string {
	return `"imageCount":{"type":"integer","minimum":0,"maximum":` + strconv.Itoa(settings.MaxImageCount) + `,"description":"Starting image count; 0 means one."},
"videoSeconds":{"type":"integer","minimum":0,"maximum":` + strconv.Itoa(settings.MaxVideoSeconds) + `,"description":"Starting video length; 0 keeps each model's own."}`
}

// asksForSettings holds a change to where Studio sends things or to which plugins run until the
// person allows it.
func asksForSettings(raw json.RawMessage) bool {
	var args struct {
		App map[string]json.RawMessage `json:"app"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return true
	}
	for key := range args.App {
		if strings.HasSuffix(key, "url") || strings.HasSuffix(key, "hosts") || key == "models.embedding" || strings.HasPrefix(key, "plugins.") && strings.HasSuffix(key, ".enabled") {
			return true
		}
	}
	return false
}

func (s services) settings(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	if err := plugin.Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	work, version, err := s.Store.Settings.Work(ctx)
	if err != nil {
		return nil, err
	}
	if work, err = s.Store.Settings.ShownWork(ctx, a, work); err != nil {
		return nil, err
	}
	out := map[string]any{"publicUrl": s.PublicURL, "work": work, "version": version}
	if tools.Admin(s.Services).Settings != nil {
		listed, err := tools.Admin(s.Services).Settings(ctx, a, plugin.None{})
		if err != nil {
			return nil, err
		}
		out["app"] = s.shownSettings(listed, nil)
	}
	return out, nil
}

// shownSettings is the app settings Administration shows, a plugin's switch, the settings of plugins that run, and those an off plugin can't start without,
// leaving out what needs a plugin that is off. Given keys, it keeps only those.
func (s services) shownSettings(listed []plugin.AppSetting, keys []string) []plugin.AppSetting {
	out := []plugin.AppSetting{}
	for _, row := range listed {
		parts := strings.Split(row.Key, ".")
		switch {
		case keys != nil && !slices.Contains(keys, row.Key):
		case len(parts) == 3 && parts[0] == "plugins" && parts[2] == "enabled":
			out = append(out, row)
		case len(parts) > 1 && parts[0] == "plugins" && !s.On(parts[1]) && !row.Required:
		case row.Needs != "" && !s.On(row.Needs):
		default:
			out = append(out, row)
		}
	}
	return out
}

func (s services) setSettings(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ImageCount   int                        `json:"imageCount"`
		VideoSeconds int                        `json:"videoSeconds"`
		Version      *int64                     `json:"version"`
		App          map[string]json.RawMessage `json:"app"`
	}
	work, _, err := s.Store.Settings.Work(ctx)
	if err != nil {
		return nil, err
	}
	args.ImageCount, args.VideoSeconds = work.ImageCount, work.VideoSeconds
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var given map[string]json.RawMessage
	if err := json.Unmarshal(raw, &given); err != nil {
		return nil, err
	}
	delete(given, "app")
	delete(given, "version")
	out := map[string]any{}
	if len(given) > 0 || args.Version != nil {
		if out["work"], err = s.saveWork(ctx, a, settings.WorkDefaults{ImageCount: args.ImageCount, VideoSeconds: args.VideoSeconds}, args.Version); err != nil {
			return nil, err
		}
	}
	if len(args.App) > 0 {
		if out["app"], err = s.saveApp(ctx, a, args.App); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, tools.Invalid("give the defaults to change, with the version, or app settings")
	}
	return out, nil
}

func (s services) saveWork(ctx context.Context, a accounts.Account, work settings.WorkDefaults, version *int64) (settings.SavedWork, error) {
	if version == nil {
		return settings.SavedWork{}, plugin.ToolError{Message: "Pass the version settings returned"}
	}
	if !work.Valid() {
		return settings.SavedWork{}, plugin.ToolError{Message: settings.ErrWorkDefaults.Error()}
	}
	err := s.Store.Settings.SaveWork(ctx, a, work, version)
	if errors.Is(err, settings.ErrStale) {
		return settings.SavedWork{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return settings.SavedWork{}, err
	}
	var saved settings.SavedWork
	if saved.Work, saved.Version, err = s.Store.Settings.Work(ctx); err != nil {
		return settings.SavedWork{}, err
	}
	if err := s.Store.Settings.PublishWork(ctx, s.Publish, saved); err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	saved.Work, err = s.Store.Settings.ShownWork(ctx, a, saved.Work)
	return saved, err
}

// saveApp sets each of Administration's values as the screen does, a plugin's switch
// after its settings so they are checked first, and answers the settings changed.
func (s services) saveApp(ctx context.Context, a accounts.Account, values map[string]json.RawMessage) ([]plugin.AppSetting, error) {
	if tools.Admin(s.Services).SetSetting == nil {
		return nil, plugin.ToolError{Message: "Studio's settings can't change here"}
	}
	listed, err := tools.Admin(s.Services).Settings(ctx, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	keys := slices.Sorted(maps.Keys(values))
	switches := func(key string) int {
		if strings.HasSuffix(key, ".enabled") {
			return 1
		}
		return 0
	}
	slices.SortStableFunc(keys, func(x, y string) int { return switches(x) - switches(y) })
	for _, key := range keys {
		if len(s.shownSettings(listed, []string{key})) == 0 {
			return nil, plugin.ToolError{Message: "No setting " + key + "; read settings for their keys"}
		}
		if listed, err = tools.Admin(s.Services).SetSetting(ctx, a, plugin.SettingChange{Key: key, Value: values[key]}); err != nil {
			return nil, err
		}
	}
	return s.shownSettings(listed, keys), nil
}
