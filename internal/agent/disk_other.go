//go:build !(linux || darwin)

package agent

func usage(string) (free, total int64, disk uint64, ok bool) { return 0, 0, 0, false }
