package signin

import (
	"context"
	"net/http"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func (a API) sessions(ctx context.Context, account accounts.Account, _ plugin.None) ([]accounts.SessionDevice, error) {
	return a.DB.Accounts.SessionDevices(ctx, account.ID, SessionOf(ctx).Key)
}

type sessionID struct {
	ID string `json:"-" path:"id"`
}

func (a API) signOutSession(ctx context.Context, account accounts.Account, in sessionID) (plugin.None, error) {
	hash, err := a.DB.Accounts.RevokeSessionDevice(ctx, account.ID, in.ID)
	if err != nil {
		return plugin.None{}, core.ItemError(err)
	}
	a.sessionsEnded(account.ID, map[string]string{in.ID: hash})
	return plugin.None{}, nil
}

// signOutOthers ends every session of the account but this one, answering with what is left.
func (a API) signOutOthers(ctx context.Context, account accounts.Account, _ plugin.None) ([]accounts.SessionDevice, error) {
	ended, err := a.DB.Accounts.RevokeOtherSessions(ctx, account.ID, SessionOf(ctx).Key)
	if err != nil {
		return nil, err
	}
	a.sessionsEnded(account.ID, ended)
	return a.sessions(ctx, account, plugin.None{})
}

// sessionsEnded closes the streams of revoked sessions, given each one's public ID and token hash.
func (a API) sessionsEnded(account int64, ended map[string]string) {
	for id, hash := range ended {
		a.Events.Disconnect(hash)
		accounts.SessionRevoked.Publish(a.Events.Publish, account, events.Removed{ID: id})
	}
}

// logout ends the browser's session, and the event streams it opened.
func (a API) logout(w http.ResponseWriter, r *http.Request) {
	key := a.Auth.SessionKey(r)
	if err := a.Auth.Logout(w, r); err != nil {
		plugin.Internal(w, err)
		return
	}
	if key != "" {
		a.Events.Disconnect(key)
	}
	w.WriteHeader(http.StatusNoContent)
}
