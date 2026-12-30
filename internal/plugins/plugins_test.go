package plugins

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

// kinds are what a reference may name.
var kinds = []string{"guide", "lora", "model", "template"}

// A plugin says where its own tables name models and LoRAs, and only its own.
func TestAPluginRefersOnlyToItsOwnTables(t *testing.T) {
	t.Parallel()
	declared := 0
	for id, p := range All {
		referring, ok := p.(interface{ References() []plugin.Reference })
		if !ok {
			continue
		}
		files, err := filepath.Glob(filepath.Join(id, "migrations", "*.sql"))
		if err != nil || len(files) == 0 {
			t.Fatalf("%s has %d migrations, %v", id, len(files), err)
		}
		var sql []byte
		for _, file := range files {
			text, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			sql = append(sql, text...)
		}
		for _, r := range referring.References() {
			declared++
			if !slices.Contains(kinds, r.Kind) {
				t.Errorf("%s names a %q", id, r.Kind)
			}
			table := regexp.MustCompile(`(?s)(?:CREATE TABLE (?:IF NOT EXISTS )?`+r.Table+`\s*\(.*?\n\)|ALTER TABLE `+r.Table+` ADD COLUMN [^;]*)`).FindAll(sql, -1)
			if !regexp.MustCompile(`(?m)(?:^|ADD COLUMN)\s*` + r.Column + `\s`).Match(bytes.Join(table, []byte("\n"))) {
				t.Errorf("%s makes no %s with a %s", id, r.Table, r.Column)
			}
		}
	}
	if declared == 0 {
		t.Error("no plugin says where it names models")
	}
}
