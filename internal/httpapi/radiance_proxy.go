package httpapi

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
)

const radianceProxyPrefix = "/admin/radiance"

// radianceRedirect ensures the dashboard opens with a trailing slash so its relative fetches
// (history, sessions, graph, server_info) resolve under /admin/radiance/.
func (a API) radianceRedirect(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !administrator(w, session) {
		return
	}
	target := radianceProxyPrefix + "/"
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	http.Redirect(w, r, target, http.StatusTemporaryRedirect)
}

// radianceProxy forwards authenticated administrator requests under /admin/radiance/ to Radiance
// with radiance.api-key-env injected server-side.
func (a API) radianceProxy(proxy http.Handler) handler {
	return func(w http.ResponseWriter, r *http.Request, session auth.Session) {
		if !administrator(w, session) {
			return
		}
		proxy.ServeHTTP(w, r)
	}
}
