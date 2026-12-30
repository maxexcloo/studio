package chat

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/store"
)

// offered is what Chat offers the rest of Studio (domains.Chats).
type offered struct{ s *service }

func (offered) Conversations(ctx context.Context, tx *sql.Tx, account int64, ids []string) ([]domains.Conversation, error) {
	return conversationsOf(ctx, tx, account, ids)
}

func (offered) RecentConversations(ctx context.Context, tx *sql.Tx, account, since int64, limit int) ([]domains.Conversation, error) {
	return recentConversations(ctx, tx, account, since, limit)
}

func (offered) Thread(ctx context.Context, tx *sql.Tx, account int64, chat string) (title string, messages []domains.ThreadMessage, err error) {
	return thread(ctx, tx, account, chat)
}

func (offered) Said(ctx context.Context, tx *sql.Tx, account int64, chat string, messages []domains.ThreadMessage) ([]domains.Said, error) {
	return said(ctx, tx, account, chat, messages)
}

func (o offered) Origin(ctx context.Context, account int64, item, origin store.Media) []string {
	return o.s.chatOrigin(ctx, account, item, origin)
}
