package httpapi

import (
	"cmp"
	"html/template"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

var sharedPage = template.Must(template.New("share").Parse(`<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}} · Studio</title>
<meta property="og:title" content="{{.Title}}">
<meta property="og:image" content="{{.PosterURL}}">
<meta name="referrer" content="no-referrer">
</head>
<body><main><h1>{{.Title}}</h1>
{{if .Video}}<video controls playsinline poster="{{.Poster}}" src="{{.File}}" style="max-width:100%"></video>
{{else}}<img src="{{.File}}" alt="{{.Title}}" style="max-width:100%">{{end}}
</main></body></html>`))

// sharedTitle is what a shared item is called, which an untitled one lacks.
func sharedTitle(item store.Media) string { return cmp.Or(item.Title, "Shared Media") }

func (a API) sharePage(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	item, err := a.DB.SharedMedia(r.Context(), token)
	if !lookup(w, err) {
		return
	}
	title := sharedTitle(item)
	base := "/api/shares/" + token
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		return
	}
	_ = sharedPage.Execute(w, struct {
		Title, Poster, PosterURL, File string
		Video                          bool
	}{title, base + "/thumb", strings.TrimRight(a.PublicURL, "/") + base + "/thumb", base + "/file", item.Kind == "video"})
}
