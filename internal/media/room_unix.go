//go:build linux || darwin

package media

import "syscall"

// free is how many bytes Studio may still write to the disk dir is on, false when that can't be told.
func free(dir string) (int64, bool) {
	var fs syscall.Statfs_t
	if syscall.Statfs(dir, &fs) != nil {
		return 0, false
	}
	return int64(fs.Bavail) * int64(fs.Bsize), true
}
