package monitoring

import (
	"cmp"
	"context"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// connection is an outside service Studio reaches.
type connection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
	Uses string `json:"uses"`
	// Plugin is the plugin that reaches it, or nothing for Studio's own.
	Plugin   string   `json:"plugin,omitempty"`
	Settings []string `json:"settings"`
	// Key names the environment variable holding its key, never the key itself.
	Key string `json:"key,omitempty"`
	// Variable is the one to put its key in while it has none, where it may want one.
	Variable string `json:"variable,omitempty"`
	health   func(context.Context) error
}

// connectionHealth is whether a connection answers.
type connectionHealth struct {
	ID      string `json:"id"`
	Healthy bool   `json:"healthy"`
	// Detail is the service's own error, for administrators.
	Detail string `json:"detail,omitempty"`
}

type connections struct {
	Data []connection `json:"data"`
}

type connectionsHealth struct {
	Data []connectionHealth `json:"data"`
}

// Connections lists the outside services Studio and its running plugins reach, A–Z by name.
func (a API) Connections(_ context.Context, account accounts.Account, _ plugin.None) (connections, error) {
	if err := core.Administrators(account); err != nil {
		return connections{}, err
	}
	return connections{a.connectionList()}, nil
}

type connectionHealthQuery struct {
	ID string `json:"-" query:"id"`
}

// connectionsHealth asks every connection (or one named by id), at once, whether it answers.
func (a API) connectionsHealth(ctx context.Context, account accounts.Account, in connectionHealthQuery) (connectionsHealth, error) {
	if err := core.Administrators(account); err != nil {
		return connectionsHealth{}, err
	}
	list := a.connectionList()
	if in.ID != "" {
		list = slices.DeleteFunc(list, func(c connection) bool { return c.ID != in.ID })
		if len(list) == 0 {
			return connectionsHealth{}, plugin.Refuse(http.StatusNotFound, "Connection not found")
		}
	}
	health := make([]connectionHealth, len(list))
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for i, c := range list {
		wg.Go(func() {
			health[i] = connectionHealth{ID: c.ID, Healthy: true}
			if err := c.health(ctx); err != nil {
				health[i] = connectionHealth{ID: c.ID, Detail: err.Error()}
			}
		})
	}
	wg.Wait()
	return connectionsHealth{health}, nil
}

func (a API) AllConnectionsHealth(ctx context.Context, account accounts.Account, _ plugin.None) (connectionsHealth, error) {
	return a.connectionsHealth(ctx, account, connectionHealthQuery{})
}

func (a API) connectionList() []connection {
	list := []connection{}
	add := func(id string, i int, c plugin.Connection) {
		if c.URL == "" {
			return
		}
		settings := c.Settings
		if settings == nil {
			settings = []string{}
		}
		list = append(list, connection{ID: cmp.Or(id, "studio") + "-" + strconv.Itoa(i), Name: c.Name, URL: c.URL, Uses: c.Uses, Plugin: id, Settings: settings, Key: c.Key, health: c.Health})
	}
	// The variable a core setting names, as Studio started; none where it runs without studio.yaml.
	env := func(key string) string {
		if a.Settings == nil {
			return ""
		}
		name, _ := a.Settings.Running[key].Value.(string)
		return name
	}
	if a.Radiance != nil {
		settings := []string{"radiance.url", "radiance.api-key-env"}
		if a.Radiance.TextURL() == "" {
			settings = append(settings, "radiance.text-url", "radiance.text-api-key-env")
		}
		add("", 0, plugin.Connection{Name: "Radiance", URL: a.Radiance.URL(), Uses: "Local Models", Settings: settings,
			Key: env("radiance.api-key-env"), Health: a.Radiance.Reach})
		if len(list) > 0 && list[0].Key == "" {
			list[0].Variable = config.Variable("radiance.api-key-env")
		}
		if textURL := a.Radiance.TextURL(); textURL != "" {
			add("", 2, plugin.Connection{Name: "Radiance", URL: textURL, Uses: "Text & Embedding Server",
				Settings: []string{"radiance.text-url", "radiance.text-api-key-env"},
				Key:      env("radiance.text-api-key-env"), Health: a.Radiance.ReachText})
			if last := &list[len(list)-1]; last.Key == "" {
				last.Variable = config.Variable("radiance.text-api-key-env")
			}
		}
	}
	if a.Agent != nil {
		add("", 1, plugin.Connection{Name: "Studio Agent", URL: a.Agent.URL(), Uses: "Model & LoRA Files", Settings: []string{"agent.url", "agent.api-key-env"},
			Key:    env("agent.api-key-env"),
			Health: func(ctx context.Context) error { _, err := a.Agent.Folders(ctx); return err }})
	}
	for _, id := range slices.Sorted(maps.Keys(a.Plugins)) {
		for i, c := range a.Plugins[id].Connections {
			add(id, i, c)
		}
	}
	slices.SortStableFunc(list, func(x, y connection) int {
		return cmp.Or(strings.Compare(strings.ToLower(x.Name), strings.ToLower(y.Name)), strings.Compare(x.Uses, y.Uses))
	})
	return list
}
