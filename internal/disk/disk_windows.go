package disk

import (
	"path/filepath"

	"golang.org/x/sys/windows"
)

// Usage reports the free and total bytes of the disk dir is on, and that disk's ID.
func Usage(dir string) (free, total int64, disk uint64, ok bool) {
	// Windows takes a relative path to be on the disk it started from, whichever one Studio runs on.
	dir, err := filepath.Abs(dir)
	if err != nil {
		return 0, 0, 0, false
	}
	path, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return 0, 0, 0, false
	}
	var volume [windows.MAX_PATH + 1]uint16
	var available, size uint64
	var serial uint32
	if windows.GetVolumePathName(path, &volume[0], uint32(len(volume))) != nil ||
		windows.GetDiskFreeSpaceEx(&volume[0], &available, &size, nil) != nil ||
		windows.GetVolumeInformation(&volume[0], nil, 0, &serial, nil, nil, nil, 0) != nil {
		return 0, 0, 0, false
	}
	return int64(available), int64(size), uint64(serial), true
}
