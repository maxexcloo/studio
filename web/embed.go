package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var content embed.FS

var Files, _ = fs.Sub(content, "dist")
