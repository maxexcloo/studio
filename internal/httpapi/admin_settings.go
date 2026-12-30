package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// Settings lets administrators read studio.yaml's app settings and set those the file leaves out.
type Settings struct {
	File config.File
	// List is every setting; the app shows and sets only the app ones.
	List []config.Setting
	// Running is each setting's value as Studio started.
	Running map[string]config.Value
	// Waiting is why each plugin that is turned on is off until a key it needs is there.
	Waiting map[string]string
	// Check reports why a configuration, with key changed, would stop Studio starting.
	Check func(cfg config.Config, key string) error
	// Restart restarts Studio, which applies changed settings.
	Restart func()
	// Apply hands the live settings (config.Setting.Live) a saved change resolves to the parts
	// that use them; nil applies nothing until Studio restarts.
	Apply func(config.Config)
	probe radianceProbe
}

// appSettings lists the settings Administration edits.
func (a API) appSettings(ctx context.Context, account accounts.Account, _ plugin.None) ([]plugin.AppSetting, error) {
	if err := core.Administrators(account); err != nil {
		return nil, err
	}
	stored, err := a.DB.Settings.All(ctx)
	if err != nil {
		return nil, err
	}
	return a.listSettings(ctx, account, stored), nil
}

// editable is the settings the app shows: studio.yaml's, less those of an updater this Studio lacks.
func (a API) editable() []config.Setting {
	app := a.Settings.File.EditableSettings(a.Settings.List)
	if a.Updater == nil {
		app = slices.DeleteFunc(slices.Clone(app), func(setting config.Setting) bool {
			return strings.HasPrefix(setting.Key, "updates.")
		})
	}
	return app
}

// setAppSetting sets or, given null, clears a setting, after checking Studio would still start with
// it. When studio.yaml is writable, edits write directly to studio.yaml; when no config file is used
// or a key is not in a read-only file, edits save to SQLite.
func (a API) setAppSetting(ctx context.Context, account accounts.Account, in plugin.SettingChange) ([]plugin.AppSetting, error) {
	if err := core.Administrators(account); err != nil {
		return nil, err
	}
	stored, err := a.DB.Settings.All(ctx)
	if err != nil {
		return nil, err
	}
	s, app := a.Settings, a.editable()
	fileWritable := s.File.Writable()
	key := in.Key
	i := indexSetting(app, key)
	if i < 0 {
		return nil, plugin.Refuse(http.StatusNotFound, "Setting not found")
	}
	if config.HasEnv(key) {
		return nil, plugin.Refuse(http.StatusConflict, "Set by "+config.EnvVar(key))
	}
	if s.File.Has(key) && !fileWritable {
		return nil, plugin.Refuse(http.StatusConflict, "Set in studio.yaml")
	}
	value, ok := settingValue(app[i], in.Value)
	if !ok {
		return nil, plugin.Refuse(http.StatusBadRequest, "Invalid "+app[i].Kind+" for "+key)
	}
	if strings.HasSuffix(key, "-env") && value != nil {
		name, _ := value.(string)
		if !config.ValidEnvName(name) {
			return nil, plugin.Refuse(http.StatusBadRequest, "Provide an environment variable name such as "+config.Variable(key))
		}
	}
	if text, _ := value.(string); settings.IsOwnPreset(text) {
		return nil, plugin.Refuse(http.StatusBadRequest, "Choose a preset offered to everyone for "+key)
	}
	if text, _ := value.(string); key == "server.public-url" && text != "" {
		if value, ok = origin(text); !ok {
			return nil, plugin.Refuse(http.StatusBadRequest, "Give the whole address and nothing after it, such as https://studio.example.org")
		}
	}
	candidateStored := maps.Clone(stored)
	candidateFile := s.File
	if fileWritable {
		candidateFile = s.File.WithSetting(key, value)
		if value == nil {
			delete(candidateStored, key)
		}
	} else {
		if value == nil {
			delete(candidateStored, key)
		} else {
			if candidateStored == nil {
				candidateStored = map[string]json.RawMessage{}
			}
			candidateStored[key], _ = json.Marshal(value)
		}
	}
	cfg, err := candidateFile.ResolveEdit(s.List, candidateStored, key)
	if err == nil && s.Check != nil {
		err = s.Check(cfg, key)
	}
	if err != nil {
		return nil, plugin.Refuse(http.StatusBadRequest, err.Error())
	}
	if key == "radiance.url" && value != nil {
		reach, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := a.Radiance.At(cfg.Radiance.URL).Reach(reach)
		cancel()
		if err != nil {
			return nil, plugin.Refuse(http.StatusBadRequest, err.Error())
		}
	}
	if fileWritable {
		if err := s.File.WriteSetting(key, value); err != nil {
			return nil, err
		}
		if value == nil {
			if err := a.DB.Settings.ClearSetting(ctx, account.ID, key); err != nil {
				return nil, core.AdminError(err)
			}
		}
	} else {
		if value == nil {
			err = a.DB.Settings.ClearSetting(ctx, account.ID, key)
		} else {
			err = a.DB.Settings.SaveSetting(ctx, account.ID, key, value, nil)
		}
		if err != nil {
			return nil, core.AdminError(err)
		}
	}
	if app[i].Live && s.Apply != nil {
		s.Apply(cfg)
	}
	return a.listSettings(ctx, account, candidateStored), nil
}

func (a API) listSettings(ctx context.Context, account accounts.Account, stored map[string]json.RawMessage) []plugin.AppSetting {
	s, app := a.Settings, a.editable()
	fileWritable := s.File.Writable()
	values := s.File.Values(s.List, stored)
	// A studio-agent beside Radiance keeps folders of its own; one too old to report them leaves them unnamed.
	var folders map[string]string
	if a.Agent != nil {
		folders, _ = a.Agent.Folders(ctx)
	}
	// Radiance's models, none while it is slow to say.
	models := sync.OnceValue(func() []radiance.Model {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		models, _ := a.Radiance.Catalogue(ctx, a.DB.Models, account)
		return models
	})
	best := sync.OnceValue(func() map[string]string {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		return tools.BestModels(ctx, a.services(), account)
	})
	// What a setting comes to: its own value, else what Studio picks while it has none.
	comes := func(key string) string {
		if text, _ := values[key].Value.(string); text != "" {
			return text
		}
		switch key {
		case "models.text":
			// A text model open on Radiance; with none open it is left to the work at hand.
			id, _ := radiance.ResidentChat(models(), "")
			return id
		case "models.mask":
			return radiance.DefaultMaskModel(models())
		case "models.vision":
			if a.Assistant != nil {
				model, _ := a.Assistant.Sees(ctx, models())
				return model
			}
		case "models.image-fast", "models.image-quality", "models.video-fast", "models.video-quality":
			return best()[key]
		}
		return ""
	}
	out := make([]plugin.AppSetting, len(app))
	for i, setting := range app {
		v := values[setting.Key]
		out[i] = plugin.AppSetting{
			Setting:  setting,
			Value:    v,
			EnvVar:   config.EnvVar(setting.Key),
			Writable: fileWritable,
			Restart:  !setting.Live && !reflect.DeepEqual(v.Value, s.Running[setting.Key].Value),
		}
		id, isSwitch := strings.CutSuffix(strings.TrimPrefix(setting.Key, "plugins."), ".enabled")
		if isSwitch && v.Value == true {
			out[i].Waiting = s.Waiting[id]
		} else if isSwitch && v.Source != "env" && (v.Source != "file" || fileWritable) {
			out[i].Missing = s.missing(stored, setting.Key)
		}
		if v.Source != "" {
			continue
		}
		if folder, ok := strings.CutPrefix(setting.Key, "agent."); ok {
			out[i].Effective = folders[folder]
		}
		// Unset, a setting shows what stands in for it, as its field says: Studio's own pick, else
		// the first setting it takes after that comes to something, else the words that end the list.
		if setting.Unset == "" {
			continue
		}
		out[i].Effective = comes(setting.Key)
		for from := range strings.SplitSeq(setting.Unset, ",") {
			if out[i].Effective != "" {
				break
			}
			if slices.ContainsFunc(s.List, func(other config.Setting) bool { return other.Key == from }) {
				out[i].Effective = comes(from)
			} else {
				out[i].Effective = from
			}
		}
	}
	return out
}

// missing is what keeps the plugin a switch turns on from starting, where that is a key only
// the environment can give.
func (s *Settings) missing(stored map[string]json.RawMessage, key string) string {
	candidate := maps.Clone(stored)
	if candidate == nil {
		candidate = map[string]json.RawMessage{}
	}
	candidateFile := s.File
	if s.File.Writable() {
		candidateFile = s.File.WithSetting(key, true)
	} else {
		candidate[key] = json.RawMessage("true")
	}
	cfg, err := candidateFile.ResolveEdit(s.List, candidate, key)
	if err == nil && s.Check != nil {
		err = s.Check(cfg, key)
	}
	env, ok := errors.AsType[*plugin.EnvError](err)
	if !ok {
		return ""
	}
	return "the environment variable " + env.Name
}

type radianceTestRequest struct {
	URL       string `json:"url"`
	APIKeyEnv string `json:"apiKeyEnv,omitempty"`
}

type radianceTestResult struct {
	OK         bool   `json:"ok"`
	Models     int    `json:"models,omitempty"`
	LatencyMs  int64  `json:"latencyMs,omitempty"`
	Error      string `json:"error,omitempty"`
	MissingEnv string `json:"missingEnv,omitempty"`
}

// testRadiance checks whether a candidate Radiance URL (and optional API key environment variable)
// answers before saving it, returning live model count and latency or a plain-English error.
func (a API) testRadiance(ctx context.Context, account accounts.Account, in radianceTestRequest) (radianceTestResult, error) {
	if err := core.Administrators(account); err != nil {
		return radianceTestResult{}, err
	}
	target := strings.TrimSpace(in.URL)
	if target == "" {
		return radianceTestResult{}, plugin.ToolError{Message: "Provide a Radiance address to test"}
	}
	var client *radiance.Client
	envName := strings.TrimSpace(in.APIKeyEnv)
	if envName != "" {
		if !config.ValidEnvName(envName) {
			return radianceTestResult{}, plugin.ToolError{Message: "Provide an environment variable name such as " + config.Variable("radiance.api-key-env")}
		}
		key := os.Getenv(envName)
		if key == "" {
			return radianceTestResult{
				Error:      "The environment variable " + envName + " is not set.",
				MissingEnv: envName,
			}, nil
		}
		client = radiance.New(target, key)
	} else if a.Radiance != nil {
		client = a.Radiance.At(target)
	} else {
		client = radiance.New(target, "")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	start := time.Now()
	models, err := client.Probe(ctx)
	latency := time.Since(start).Milliseconds()
	if err != nil {
		return radianceTestResult{Error: err.Error(), LatencyMs: latency}, nil
	}
	return radianceTestResult{OK: true, Models: models, LatencyMs: latency}, nil
}

// exportSettings downloads Studio's effective non-default configuration as studio.yaml,
// omitting secret values and referencing secrets only by environment variable name.
func (a API) exportSettings(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	if !plugin.Respond(w, core.Administrators(account), "") {
		return
	}
	stored, err := a.DB.Settings.All(r.Context())
	if !plugin.Respond(w, err, "") {
		return
	}
	raw, err := a.Settings.File.ExportYAML(a.Settings.List, stored)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="studio.yaml"`)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

// restart restarts Studio for an administrator, applying changed settings.
func (a API) restart(ctx context.Context, account accounts.Account, _ plugin.None) (plugin.None, error) {
	if err := core.Administrators(account); err != nil {
		return plugin.None{}, err
	}
	if err := a.starts(ctx); err != nil {
		return plugin.None{}, err
	}
	go a.Settings.Restart()
	return plugin.None{}, nil
}

// starts refuses a restart that Studio wouldn't come back from, saying what its settings lack.
func (a API) starts(ctx context.Context) error {
	s := a.Settings
	stored, err := a.DB.Settings.All(ctx)
	if err != nil {
		return err
	}
	// studio.yaml as it is now, which may have been edited since Studio read it.
	file, err := config.Read(s.File.Path())
	var cfg config.Config
	if err == nil {
		cfg, err = file.Resolve(s.List, stored)
	}
	if err == nil && s.Check != nil {
		err = s.Check(cfg, "")
	}
	// A plugin whose key is unset waits for it rather than stopping Studio.
	if _, waits := errors.AsType[*plugin.EnvError](err); err == nil || waits {
		return nil
	}
	return plugin.Refuse(http.StatusConflict, "Studio can't restart until this is set right: "+err.Error())
}

// origin is an address as browsers name it in their requests, which must match Studio's own.
func origin(address string) (string, bool) {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" {
		return "", false
	}
	host := strings.ToLower(u.Host)
	switch u.Scheme {
	case "http":
		host = strings.TrimSuffix(host, ":80")
	case "https":
		host = strings.TrimSuffix(host, ":443")
	default:
		return "", false
	}
	return u.Scheme + "://" + strings.TrimSuffix(host, ":"), true
}

func indexSetting(list []config.Setting, key string) int {
	for i, s := range list {
		if s.Key == key {
			return i
		}
	}
	return -1
}

// settingValue checks a JSON value against a setting's kind and bounds, nil for null.
func settingValue(setting config.Setting, raw json.RawMessage) (any, bool) {
	kind := setting.Kind
	if len(raw) == 0 || string(raw) == "null" {
		return nil, true
	}
	var err error
	switch kind {
	case "text":
		var v string
		if err = json.Unmarshal(raw, &v); err == nil && v == strings.TrimSpace(v) && v != "" {
			return v, true
		}
	case "number":
		var v int
		if err = json.Unmarshal(raw, &v); err == nil && (setting.Min == nil || v >= *setting.Min) && (setting.Max == nil || v <= *setting.Max) {
			return v, true
		}
	case "switch":
		var v bool
		if err = json.Unmarshal(raw, &v); err == nil {
			return v, true
		}
	case "list":
		var v []string
		if err = json.Unmarshal(raw, &v); err == nil && !containsBlank(v) {
			return v, true
		}
	}
	return nil, false
}

func containsBlank(values []string) bool {
	for _, v := range values {
		if strings.TrimSpace(v) != v || v == "" {
			return true
		}
	}
	return false
}
