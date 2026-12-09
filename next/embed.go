// Package next embeds the build of the Solid web app, which Studio serves at /next/ until it
// replaces the current app.
package next

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var content embed.FS

var Files, _ = fs.Sub(content, "dist")
