// Package frontend embeds the web app's build, which Studio serves.
package frontend

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var content embed.FS

var Files, _ = fs.Sub(content, "dist")
