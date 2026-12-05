package web

//go:generate go run ../cmd/studiocontract -root ..

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var content embed.FS

var Files, _ = fs.Sub(content, "dist")
