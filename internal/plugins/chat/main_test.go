package chat_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
)

func TestMain(m *testing.M) { apitest.Main(m) }

func libraryStudio(t *testing.T, url string) apitest.Fixture {
	t.Helper()
	return apitest.PluginStudio(t, url, map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}})
}
