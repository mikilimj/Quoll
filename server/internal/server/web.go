//go:build webassets

package server

import (
	"embed"
	"io/fs"
)

//go:embed dist
var web embed.FS

func EmbeddedWeb() fs.FS {
	assets, err := fs.Sub(web, "dist")
	if err != nil {
		panic(err)
	}
	return assets
}
