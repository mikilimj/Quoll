//go:build !webassets

package server

import "io/fs"

func EmbeddedWeb() fs.FS { return nil }
