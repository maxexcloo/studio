package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestCreateAdminMakesTheFirstAdministratorOnce(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte("auth:\n  mode: local\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	settings := &appsettings.Settings{File: file, List: config.Settings(plugin.SettingTypes(plugins.All))}
	if err := createAdmin(t.Context(), settings, dir, "Ada", strings.NewReader("correct horse\n")); err != nil {
		t.Fatal(err)
	}
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if needs, err := db.Accounts.NeedsSetUp(t.Context()); err != nil || needs {
		t.Fatalf("Studio still needs set-up: %v", err)
	}
	if err := createAdmin(t.Context(), settings, dir, "grace", strings.NewReader("another one\n")); !errors.Is(err, accounts.ErrSetUp) {
		t.Fatalf("a second administrator: %v", err)
	}
}
