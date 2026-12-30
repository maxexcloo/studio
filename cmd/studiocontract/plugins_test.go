package main

import (
	"reflect"
	"testing"

	chat "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A plugin's parts all name their types after the plugin, however deep they are, and anything else after its
// own package.
func TestAPluginPartsTypeIsNamedAfterThePlugin(t *testing.T) {
	for want, of := range map[string]reflect.Type{
		"CivitaiModelFile": reflect.TypeFor[browse.ModelFile](),
		"ChatConversation": reflect.TypeFor[chat.Conversation](),
		"RadianceModel":    reflect.TypeFor[radiance.Model](),
	} {
		if got := typeName(of); got != want {
			t.Errorf("%s is %s, want %s", of, got, want)
		}
	}
}
