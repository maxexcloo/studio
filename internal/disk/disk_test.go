package disk

import (
	"os"
	"path/filepath"
	"testing"
)

func TestUsage(t *testing.T) {
	dir := t.TempDir()
	free, total, id, ok := Usage(dir)
	if !ok || free <= 0 || free > total {
		t.Fatalf("%d of %d bytes free, ok %v", free, total, ok)
	}
	inner := filepath.Join(dir, "inner")
	if err := os.Mkdir(inner, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, _, other, ok := Usage(inner); !ok || other != id {
		t.Fatalf("a folder and one inside it are on disks %d and %d, ok %v", id, other, ok)
	}
}
