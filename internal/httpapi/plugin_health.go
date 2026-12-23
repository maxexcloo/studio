package httpapi

import (
	"context"
	"maps"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// pluginHealth is whether the outside service a running plugin depends on answers.
type pluginHealth struct {
	Plugin  string `json:"plugin"`
	Healthy bool   `json:"healthy"`
	// Detail is the service's own error, for administrators.
	Detail string `json:"detail,omitempty"`
}

// pluginsHealth asks every running plugin with a health check, at once, and lists them A–Z.
func (a API) pluginsHealth(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	list := []pluginHealth{}
	for _, id := range slices.Sorted(maps.Keys(a.Plugins)) {
		if a.Plugins[id].Health != nil {
			list = append(list, pluginHealth{Plugin: id})
		}
	}
	var wg sync.WaitGroup
	for i := range list {
		wg.Go(func() {
			if err := a.Plugins[list[i].Plugin].Health(ctx); err != nil {
				list[i].Detail = err.Error()
			} else {
				list[i].Healthy = true
			}
		})
	}
	wg.Wait()
	plugin.JSON(w, 200, map[string]any{"data": list})
}
