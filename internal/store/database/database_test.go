package database_test

import (
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/database"
)

func TestSQLiteFileURI(t *testing.T) {
	t.Parallel()
	query := url.Values{"_pragma": {"foreign_keys(ON)"}}
	cases := []struct {
		name string
		path string
		want string
	}{
		{
			name: "unix path",
			path: "/var/lib/studio/studio.sqlite",
			want: "file:///var/lib/studio/studio.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "windows drive path",
			path: `D:\Ternary\studio\data\studio.sqlite`,
			want: "file:///D:/Ternary/studio/data/studio.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "windows extended drive path",
			path: `\\?\D:\Ternary\studio\data\studio.sqlite`,
			want: "file:///D:/Ternary/studio/data/studio.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "windows unc path",
			path: `\\fileserver\studio\data\studio.sqlite`,
			want: "file://fileserver/studio/data/studio.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "windows extended unc path",
			path: `\\?\UNC\fileserver\studio\data\studio.sqlite`,
			want: "file://fileserver/studio/data/studio.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "unix spaces and special characters",
			path: "/tmp/my studio/a#b?c%20.sqlite",
			want: "file:///tmp/my%20studio/a%23b%3Fc%2520.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "windows spaces and special characters",
			path: `C:\Users\Ada Lovelace\a#b?c%d\studio.sqlite`,
			want: "file:///C:/Users/Ada%20Lovelace/a%23b%3Fc%25d/studio.sqlite?_pragma=foreign_keys%28ON%29",
		},
		{
			name: "unc spaces and special characters",
			path: `\\server\my share\a#b?c%d.sqlite`,
			want: "file://server/my%20share/a%23b%3Fc%25d.sqlite?_pragma=foreign_keys%28ON%29",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := database.FileURI(tc.path, query); got != tc.want {
				t.Errorf("sqliteFileURI(%q) = %q, want %q", tc.path, got, tc.want)
			}
		})
	}
}

func TestOpenHandlesSpacesAndSpecialCharacters(t *testing.T) {
	t.Parallel()
	sub, name := "my dir #1?%20", "studio#1?%25.sqlite"
	if runtime.GOOS == "windows" {
		// '?' is forbidden in Windows filenames.
		sub, name = "my dir #1 %20", "studio#1%25.sqlite"
	}
	dir := filepath.Join(t.TempDir(), sub)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	s, err := store.Open(t.Context(), path)
	if err != nil {
		t.Fatalf("Open(%q): %v", path, err)
	}
	defer s.Close()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("database file not created at %q: %v", path, err)
	}
}
