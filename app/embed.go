// Package app embeds the Expo web export that Studio serves.
package app

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var content embed.FS

var Files, _ = fs.Sub(content, "dist")
