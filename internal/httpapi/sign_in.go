package httpapi

import (
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// signIn tells the sign-in screen how to ask: the mode, and for local sign-in whether Studio
// still needs its first administrator, which the first visit sets up.
func (a API) signIn(w http.ResponseWriter, r *http.Request) {
	setUp, err := a.Auth.NeedsSetUp(r.Context())
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, http.StatusOK, struct {
		Mode string `json:"mode"`
		// Password says single sign-on also takes an administrator's password.
		Password bool `json:"password"`
		SetUp    bool `json:"setUp"`
	}{a.Auth.Mode(), a.Auth.Passwords(), setUp})
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// password signs a local account in with its username and password.
func (a API) password(w http.ResponseWriter, r *http.Request) {
	var body credentials
	if plugin.Decode(w, r, &body) {
		signInResult(w, a.Auth.SignInWithPassword(w, r, body.Username, body.Password))
	}
}

// setUp makes local sign-in's first administrator, once.
func (a API) setUp(w http.ResponseWriter, r *http.Request) {
	var body credentials
	if plugin.Decode(w, r, &body) {
		signInResult(w, a.Auth.SetUp(w, r, body.Username, body.Password))
	}
}

// changePassword replaces the account's own local password.
func (a API) changePassword(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var body struct {
		Current  string `json:"current"`
		Password string `json:"password"`
	}
	if !plugin.Decode(w, r, &body) {
		return
	}
	ended, err := a.Auth.ChangePassword(r.Context(), session.Account.ID, session.Key, body.Current, body.Password)
	if err == nil {
		for id, hash := range ended {
			a.Events.Disconnect(hash)
			a.Events.Publish(session.Account.ID, "session.revoked", map[string]string{"id": id})
		}
	}
	signInResult(w, err)
}

// changeUsername renames the username the account signs in with, behind its current password.
func (a API) changeUsername(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var body struct {
		Current  string `json:"current"`
		Username string `json:"username"`
	}
	if !plugin.Decode(w, r, &body) {
		return
	}
	err := a.Auth.ChangeUsername(r.Context(), session.Account.ID, body.Current, body.Username)
	if err == nil {
		a.notifyAccess(r, "account.changed", session.Account.ID, "")
	}
	signInResult(w, err)
}

func signInResult(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrWrongPassword):
		plugin.Problem(w, http.StatusUnauthorized, err.Error())
	case errors.Is(err, auth.ErrTooManyTries):
		plugin.Problem(w, http.StatusTooManyRequests, err.Error())
	case errors.Is(err, auth.ErrShortPassword), errors.Is(err, auth.ErrLongPassword), errors.Is(err, auth.ErrUsername):
		plugin.Problem(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, store.ErrSetUp), errors.Is(err, store.ErrUsernameTaken):
		plugin.Problem(w, http.StatusConflict, err.Error())
	case err != nil:
		plugin.Internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
