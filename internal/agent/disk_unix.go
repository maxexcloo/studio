//go:build linux || darwin

package agent

import "syscall"

// usage reports the free and total bytes of the disk dir is on, and that disk's ID.
func usage(dir string) (free, total int64, disk uint64, ok bool) {
	var fs syscall.Statfs_t
	var st syscall.Stat_t
	if syscall.Statfs(dir, &fs) != nil || syscall.Stat(dir, &st) != nil {
		return 0, 0, 0, false
	}
	size := int64(fs.Bsize)
	return int64(fs.Bavail) * size, int64(fs.Blocks) * size, uint64(st.Dev), true
}
