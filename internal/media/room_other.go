//go:build !(linux || darwin)

package media

func free(string) (int64, bool) { return 0, false }
