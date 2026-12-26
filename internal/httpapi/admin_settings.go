package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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

// appSetting is a setting with its value and source (env, file, app or default; empty while unset).
// EnvVar is the STUDIO_* environment variable that overrides this setting.
// Writable says studio.yaml on disk can be updated in-app rather than locking file values.
// Restart marks a value that differs from the one Studio runs with until it restarts.
// Effective is what an unset setting runs with, where that isn't a default: a folder studio-agent
// reports, the model another setting names, or what Studio uses in its place.
// Missing is the key an off plugin's switch waits for, which only the environment gives.
// Waiting is why a plugin that is turned on is off until a key is there.
type appSetting struct {
	config.Setting
	config.Value
	EnvVar    string `json:"envVar"`
	Writable  bool   `json:"writable,omitempty"`
	Restart   bool   `json:"restart"`
	Effective string `json:"effective,omitempty"`
	Missing   string `json:"missing,omitempty"`
	Waiting   string `json:"waiting,omitempty"`
}

// appSettings lists editable settings (GET) and sets or, given null, clears one (PUT), after
// checking Studio would still start with it. When studio.yaml is writable, edits write directly
// to studio.yaml; when no config file is used or a key is not in a read-only file, edits save
// to SQLite.
func (a API) appSettings(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	ctx := r.Context()
	stored, err := a.DB.Settings(ctx)
	if !lookup(w, err) {
		return
	}
	s := a.Settings
	fileWritable := s.File.Writable()
	app := s.File.EditableSettings(s.List)
	if a.Updater == nil {
		app = slices.DeleteFunc(slices.Clone(app), func(setting config.Setting) bool {
			return strings.HasPrefix(setting.Key, "updates.")
		})
	}
	if r.Method == http.MethodPut {
		key := r.PathValue("key")
		i := indexSetting(app, key)
		if i < 0 {
			plugin.Problem(w, http.StatusNotFound, "Setting not found")
			return
		}
		if config.HasEnv(key) {
			plugin.Problem(w, http.StatusConflict, "Set by "+config.EnvVar(key))
			return
		}
		if s.File.Has(key) && !fileWritable {
			plugin.Problem(w, http.StatusConflict, "Set in studio.yaml")
			return
		}
		var body struct {
			Value json.RawMessage `json:"value"`
		}
		if !plugin.Decode(w, r, &body) {
			return
		}
		value, ok := settingValue(app[i], body.Value)
		if !ok {
			plugin.Problem(w, http.StatusBadRequest, "Invalid "+app[i].Kind+" for "+key)
			return
		}
		if strings.HasSuffix(key, "-env") && value != nil {
			name, _ := value.(string)
			if !config.ValidEnvName(name) {
				plugin.Problem(w, http.StatusBadRequest, "Provide an environment variable name such as "+config.Variable(key))
				return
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
			plugin.Problem(w, http.StatusBadRequest, err.Error())
			return
		}
		if key == "radiance.url" && value != nil {
			reach, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := a.Radiance.At(cfg.Radiance.URL).Reach(reach)
			cancel()
			if err != nil {
				plugin.Problem(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		if fileWritable {
			if err := s.File.WriteSetting(key, value); err != nil {
				plugin.Internal(w, err)
				return
			}
			if value == nil {
				if err := a.DB.ClearSetting(ctx, session.Account.ID, key); !adminResult(w, err) {
					return
				}
			}
		} else {
			if value == nil {
				err = a.DB.ClearSetting(ctx, session.Account.ID, key)
			} else {
				err = a.DB.SaveSetting(ctx, session.Account.ID, key, value, nil)
			}
			if !adminResult(w, err) {
				return
			}
		}
		if app[i].Live && s.Apply != nil {
			s.Apply(cfg)
		}
		stored = candidateStored
	}
	values := s.File.Values(s.List, stored)
	// A studio-agent beside Radiance keeps folders of its own; one too old to report them leaves them unnamed.
	var folders map[string]string
	if a.Agent != nil {
		folders, _ = a.Agent.Folders(ctx)
	}
	// Unset, the While You're Here model is a text model open on Radiance; with none open, or
	// Radiance slow to say, it is left to the work at hand.
	resident := sync.OnceValue(func() string {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		models, _ := a.Radiance.Catalogue(ctx, a.DB, session.Account)
		id, _ := radiance.ResidentChat(models, "")
		return id
	})
	// What a setting comes to: its own value, else what Studio picks while it has none.
	comes := func(key string) string {
		if text, _ := values[key].Value.(string); text != "" {
			return text
		}
		if key == "assistant.model" {
			return resident()
		}
		return ""
	}
	out := make([]appSetting, len(app))
	for i, setting := range app {
		v := values[setting.Key]
		out[i] = appSetting{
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
	plugin.JSON(w, http.StatusOK, out)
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
func (a API) testRadiance(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	var body radianceTestRequest
	if !plugin.Decode(w, r, &body) {
		return
	}
	target := strings.TrimSpace(body.URL)
	if target == "" {
		plugin.Problem(w, http.StatusBadRequest, "Provide a Radiance address to test")
		return
	}
	var client *radiance.Client
	envName := strings.TrimSpace(body.APIKeyEnv)
	if envName != "" {
		if !config.ValidEnvName(envName) {
			plugin.Problem(w, http.StatusBadRequest, "Provide an environment variable name such as "+config.Variable("radiance.api-key-env"))
			return
		}
		key := os.Getenv(envName)
		if key == "" {
			plugin.JSON(w, http.StatusOK, radianceTestResult{
				Error:      "The environment variable " + envName + " is not set.",
				MissingEnv: envName,
			})
			return
		}
		client = radiance.New(target, key)
	} else if a.Radiance != nil {
		client = a.Radiance.At(target)
	} else {
		client = radiance.New(target, "")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	start := time.Now()
	models, err := client.Probe(ctx)
	latency := time.Since(start).Milliseconds()
	if err != nil {
		plugin.JSON(w, http.StatusOK, radianceTestResult{Error: err.Error(), LatencyMs: latency})
		return
	}
	plugin.JSON(w, http.StatusOK, radianceTestResult{OK: true, Models: models, LatencyMs: latency})
}

// exportSettings downloads Studio's effective non-default configuration as studio.yaml,
// omitting secret values and referencing secrets only by environment variable name.
func (a API) exportSettings(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	stored, err := a.DB.Settings(r.Context())
	if !lookup(w, err) {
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
func (a API) restart(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	w.WriteHeader(http.StatusAccepted)
	go a.Settings.Restart()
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
