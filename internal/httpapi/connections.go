package httpapi

import (
	"cmp"
	"context"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// connection is an outside service Studio reaches, named by its configured host.
type connection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
	Uses string `json:"uses"`
	// Plugin is the plugin that reaches it, or nothing for Studio's own.
	Plugin   string   `json:"plugin,omitempty"`
	Settings []string `json:"settings"`
	health   func(context.Context) error
}

// connectionHealth is whether a connection answers.
type connectionHealth struct {
	ID      string `json:"id"`
	Healthy bool   `json:"healthy"`
	// Detail is the service's own error, for administrators.
	Detail string `json:"detail,omitempty"`
}

// connections lists the outside services Studio and its running plugins reach, A–Z by name.
func (a API) connections(w http.ResponseWriter, _ *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	plugin.JSON(w, 200, map[string]any{"data": a.connectionList()})
}

// connectionsHealth asks every connection, at once, whether it answers.
func (a API) connectionsHealth(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	list := a.connectionList()
	health := make([]connectionHealth, len(list))
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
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
	plugin.JSON(w, 200, map[string]any{"data": health})
}

func (a API) connectionList() []connection {
	list := []connection{}
	add := func(id string, i int, c plugin.Connection) {
		if c.URL == "" {
			return
		}
		name := c.URL
		if u, err := url.Parse(c.URL); err == nil && u.Host != "" {
			name = u.Host
		}
		settings := c.Settings
		if settings == nil {
			settings = []string{}
		}
		list = append(list, connection{ID: cmp.Or(id, "studio") + "-" + strconv.Itoa(i), Name: name, URL: c.URL, Uses: c.Uses, Plugin: id, Settings: settings, health: c.Health})
	}
	if a.Radiance != nil {
		add("", 0, plugin.Connection{URL: a.Radiance.URL(), Uses: "Local models", Settings: []string{"radiance.url"}, Health: a.Radiance.Health})
	}
	if a.Agent != nil {
		add("", 1, plugin.Connection{URL: a.Agent.URL(), Uses: "Radiance's model and LoRA files", Settings: []string{"agent.url"},
			Health: func(ctx context.Context) error { _, err := a.Agent.Folders(ctx); return err }})
	}
	for _, id := range slices.Sorted(maps.Keys(a.Plugins)) {
		for i, c := range a.Plugins[id].Connections {
			add(id, i, c)
		}
	}
	slices.SortStableFunc(list, func(x, y connection) int { return strings.Compare(x.Name, y.Name) })
	return list
}
