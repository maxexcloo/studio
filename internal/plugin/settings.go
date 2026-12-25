package plugin

import (
	"errors"
	"maps"
	"os"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/config"
)

// EnvError is a key a setting ending -env doesn't give: Name is the unset variable, the one it
// names or its own (config.Variable).
type EnvError struct{ Field, Name string }

func (e *EnvError) Error() string {
	return e.Field + ": the environment variable " + e.Name + " is not set"
}

func Env(field, name string) (string, error) {
	if name == "" {
		return "", &EnvError{Field: field}
	}
	if value := os.Getenv(name); value != "" {
		return value, nil
	}
	return "", &EnvError{Field: field, Name: name}
}

// Waiting is why each enabled plugin that can't run for now is off: a key its environment doesn't
// give, or a plugin it needs that waits for one.
func Waiting(registered map[string]Plugin, configs map[string]config.Plugin, services Services) map[string]string {
	services.share(registered, configs)
	services.Publish = func(int64, string, any) error { return nil }
	waiting := map[string]string{}
	var ids []string
	for _, id := range slices.Sorted(maps.Keys(configs)) {
		if !configs[id].Enabled {
			continue
		}
		_, err := configure(registered, id, configs[id], services)
		if env, ok := errors.AsType[*EnvError](err); ok {
			waiting[id] = "Off until " + env.Name + " is set"
			ids = append(ids, id)
		}
	}
	for len(ids) > 0 {
		need := ids[0]
		ids = ids[1:]
		for _, id := range slices.Sorted(maps.Keys(configs)) {
			p, ok := registered[id].(dependent)
			if ok && configs[id].Enabled && waiting[id] == "" && slices.Contains(p.Needs(), need) {
				waiting[id] = "Off until " + strings.ToUpper(need[:1]) + need[1:] + " is on"
				ids = append(ids, id)
			}
		}
	}
	return waiting
}
