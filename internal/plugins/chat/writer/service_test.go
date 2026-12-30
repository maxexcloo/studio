package writer

import (
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// testWriter writes for the conversations of what Chat's parts share.
func testWriter(shared *assistant.Service) *Service {
	return New(shared, conversations.New(shared, files.New(shared)))
}

// replying is a writer whose model gives each reply in turn, and the messages it was asked with.
func replying(t *testing.T, replies ...string) (*Service, accounts.Account, *[][]radiance.ChatMessage) {
	shared, a, asked := chattest.Replying(t, replies...)
	return testWriter(shared), a, asked
}
