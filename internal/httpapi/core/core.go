// Package core is what every part of Studio's API asks and answers alike: a route as a part hands it over, a
// page of a list, the refusals they share, and telling people their access changed.
//
// Nothing about one subject goes in, even while two parts want it: it belongs to the one it is about, which
// the other imports, or to a package beneath the API. It keeps nothing, and imports no other part.
package core

import (
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Route is one of Studio's routes, as the part that serves it hands it over. It can't say who may ask it: the
// API has everyone sign in first, but for its own short list (httpapi's open).
type Route struct {
	Pattern string
	Handler plugin.Handler
}

// NotifyAccess has whoever a change to an account or group reaches read their access again.
func NotifyAccess(ctx context.Context, db *store.Store, publish func(int64, string, any) error, kind events.Kind[accounts.AccessChange], account int64, group string) {
	ids, err := db.Accounts.AccessRecipients(ctx, account, group)
	if err != nil {
		slog.Error("find access event recipients", "error", err)
		return
	}
	for _, recipient := range ids {
		kind.Publish(publish, recipient, accounts.AccessChange{AccountID: account, GroupID: group})
	}
}
