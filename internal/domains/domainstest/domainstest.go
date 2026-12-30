// Package domainstest fakes Studio's domains for the tests of what calls them.
package domainstest

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Taste steers every account as Steers says, with what Knows says of models; the rest is off.
type Taste struct {
	domains.NoTaste
	Steers taste.Steering
	Knows  taste.Facts
}

func (t Taste) Steering(context.Context, int64, string) (taste.Steering, error) { return t.Steers, nil }

func (t Taste) Facts(context.Context) (taste.Facts, error) { return t.Knows, nil }

// Chats has the chats Kept, all of them recent, and says Traces of an item; the rest is off.
type Chats struct {
	domains.NoChats
	Kept   []domains.Conversation
	Traces func(item, origin items.Media) []string
}

func (c Chats) Conversations(_ context.Context, _ *sql.Tx, _ int64, ids []string) (kept []domains.Conversation, _ error) {
	for _, chat := range c.Kept {
		for _, id := range ids {
			if chat.ID == id {
				kept = append(kept, chat)
			}
		}
	}
	return kept, nil
}

func (c Chats) RecentConversations(context.Context, *sql.Tx, int64, int64, int) ([]domains.Conversation, error) {
	return c.Kept, nil
}

func (c Chats) Origin(_ context.Context, _ int64, item, origin items.Media) []string {
	if c.Traces == nil {
		return nil
	}
	return c.Traces(item, origin)
}
