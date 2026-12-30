package main

import (
	"reflect"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	chat "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// The parts of a plugin, of Library and of the store all name their types after the whole, however deep they
// are, and anything else after its own package.
func TestAPartsTypeIsNamedAfterTheWhole(t *testing.T) {
	for want, of := range map[string]reflect.Type{
		"CivitaiModelFile": reflect.TypeFor[browse.ModelFile](),
		"ChatConversation": reflect.TypeFor[chat.Conversation](),
		"LibraryEntry":     reflect.TypeFor[records.Entry](),
		"StoreSettings":    reflect.TypeFor[provenance.Settings](),
		"CapabilitySet":    reflect.TypeFor[capability.Set](),
		"RadianceModel":    reflect.TypeFor[radiance.Model](),
	} {
		if got := typeName(of); got != want {
			t.Errorf("%s is %s, want %s", of, got, want)
		}
	}
}
