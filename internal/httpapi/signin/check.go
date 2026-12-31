package signin

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
)

type sessionKey struct{}

// SessionOf is the session a signed-in request came with, for a call that needs more than its account.
func SessionOf(ctx context.Context) auth.Session {
	session, _ := ctx.Value(sessionKey{}).(auth.Session)
	return session
}

// meantForAnother reports whether a request came from a page of Studio's that loaded for an account
// other than the one now signed in. A browser's tabs share one session, so a tab left open while
// another signs in as someone else would save its text, and all else, as them. The web app sends the
// number of its page's account with every request, in a header or, as an event stream can't set any,
// in its address. It is for the web app's sake and no permission check: it never chooses the
// account, and a request without it, such as an image's or a script's, is served as its session's.
func meantForAnother(r *http.Request, account int64) bool {
	meant := r.Header.Get("Studio-Account")
	if meant == "" {
		meant = r.URL.Query().Get("studio-account")
	}
	return meant != "" && meant != strconv.FormatInt(account, 10)
}

// Required is the one check before every route that needs an account: it signs the caller in, or refuses
// them or a page that is another account's before next runs, and hands next the session.
func (a API) Required(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		session, err := a.Auth.Authenticate(w, r)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			plugin.Problem(w, http.StatusUnauthorized, "Sign in to Studio")
		case err != nil:
			plugin.Internal(w, err)
		case meantForAnother(r, session.Account.ID):
			plugin.JSON(w, http.StatusConflict, map[string]any{"error": "Studio is signed in as someone else", "code": "other-account", "account": session.Account.ID})
		default:
			a.Background.Touch()
			ctx := plugin.WithSession(context.WithValue(r.Context(), sessionKey{}, session), session.Key)
			next(w, r.WithContext(fleet.ShowLoads(radiance.WithTrace(ctx), a.Events.Publish, a.Radiance, a.DB, session.Account)))
		}
	}
}
