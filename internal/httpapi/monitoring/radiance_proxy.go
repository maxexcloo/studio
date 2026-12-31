package monitoring

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/signin"
	"github.com/maxexcloo/studio/internal/plugin"
)

const RadianceProxyPrefix = "/admin/radiance"

// RadianceRedirect ensures the dashboard opens with a trailing slash so its relative fetches
// (history, sessions, graph, server_info) resolve under /admin/radiance/.
func (a API) RadianceRedirect(w http.ResponseWriter, r *http.Request) {
	if !plugin.Respond(w, core.Administrators(signin.SessionOf(r.Context()).Account), "") {
		return
	}
	target := RadianceProxyPrefix + "/"
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	http.Redirect(w, r, target, http.StatusTemporaryRedirect)
}

// RadianceProxy forwards authenticated administrator requests under /admin/radiance/ to Radiance
// with radiance.api-key-env injected server-side.
func (a API) RadianceProxy(proxy http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !plugin.Respond(w, core.Administrators(signin.SessionOf(r.Context()).Account), "") {
			return
		}
		proxy.ServeHTTP(w, r)
	}
}
