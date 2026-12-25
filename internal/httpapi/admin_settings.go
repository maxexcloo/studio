package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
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

// appSetting is a setting with its value and source (file, app or default; empty while unset).
// Restart marks a value that differs from the one Studio runs with until it restarts.
// Effective is what an unset setting runs with, where that isn't a default: a folder studio-agent
// reports, the model another setting names, or what Studio uses in its place.
// Missing is the key an off plugin's switch waits for, which only the environment gives.
// Waiting is why a plugin that is turned on is off, its Value false, until a key is there.
type appSetting struct {
	config.Setting
	config.Value
	Restart   bool   `json:"restart"`
	Effective string `json:"effective,omitempty"`
	Missing   string `json:"missing,omitempty"`
	Waiting   string `json:"waiting,omitempty"`
}

// appSettings lists the app settings (GET) and sets or, given null, clears one the file leaves
// out (PUT), after checking Studio would still start with it.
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
	app := config.AppSettings(s.List)
	if r.Method == http.MethodPut {
		key := r.PathValue("key")
		i := indexSetting(app, key)
		if i < 0 {
			plugin.Problem(w, http.StatusNotFound, "Setting not found")
			return
		}
		if s.File.Has(key) {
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
		candidate := maps.Clone(stored)
		if value == nil {
			delete(candidate, key)
		} else {
			candidate[key], _ = json.Marshal(value)
		}
		cfg, err := s.File.Resolve(s.List, candidate)
		if err == nil {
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
		if value == nil {
			err = a.DB.ClearSetting(ctx, session.Account.ID, key)
		} else {
			err = a.DB.SaveSetting(ctx, session.Account.ID, key, value, nil)
		}
		if !adminResult(w, err) {
			return
		}
		if app[i].Live && s.Apply != nil {
			s.Apply(cfg)
		}
		stored = candidate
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
		out[i] = appSetting{Setting: setting, Value: v, Restart: !setting.Live && !reflect.DeepEqual(v.Value, s.Running[setting.Key].Value)}
		id := strings.TrimSuffix(strings.TrimPrefix(setting.Key, "plugins."), ".enabled")
		if reason := s.Waiting[id]; reason != "" && v.Value == true {
			out[i].Value.Value, out[i].Waiting = false, reason
		} else if strings.HasSuffix(setting.Key, ".enabled") && v.Value != true && v.Source != "file" {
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
	candidate[key] = json.RawMessage("true")
	cfg, err := s.File.Resolve(s.List, candidate)
	if err == nil {
		err = s.Check(cfg, key)
	}
	env, ok := errors.AsType[*plugin.EnvError](err)
	if !ok {
		return ""
	}
	return "the environment variable " + env.Name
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
