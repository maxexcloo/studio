package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// signInOptions tell the sign-in screen how to ask.
type signInOptions struct {
	Mode string `json:"mode"`
	// Password says single sign-on also takes an administrator's password.
	Password bool `json:"password"`
	// SetUp says local sign-in still needs its first administrator, which the first visit sets up.
	SetUp bool `json:"setUp"`
}

func (a API) signIn(ctx context.Context, _ store.Account, _ plugin.None) (signInOptions, error) {
	setUp, err := a.Auth.NeedsSetUp(ctx)
	return signInOptions{a.Auth.Mode(), a.Auth.Passwords(), setUp}, err
}

// signInAnswer is what the single sign-on provider sends the browser back with.
type signInAnswer struct {
	Code  string `json:"-" query:"code"`
	State string `json:"-" query:"state"`
}

// appChallenge is the PKCE proof the native app starts single sign-on with.
type appChallenge struct {
	Challenge string `json:"-" query:"code_challenge"`
	Method    string `json:"-" query:"code_challenge_method"`
}

// appToken is the native app's session token.
type appToken struct {
	Token string `json:"token"`
}

// token signs the native app in.
func (a API) token(w http.ResponseWriter, r *http.Request) {
	var body auth.TokenRequest
	if !plugin.Decode(w, r, &body) {
		return
	}
	token, err := a.Auth.Token(r, body)
	if plugin.Respond(w, signInError(err), "") {
		plugin.JSON(w, http.StatusOK, appToken{token})
	}
}

type returnTo struct {
	To string `json:"-" query:"to"`
}

// returnTo sends the browser back to a page of the app. The service worker answers every page itself,
// so this is how a browser meets the login of a proxy in front of Studio.
func (a API) returnTo(w http.ResponseWriter, r *http.Request) {
	to, err := url.Parse(r.URL.Query().Get("to"))
	if err != nil || to.IsAbs() || to.Host != "" || !strings.HasPrefix(to.Path, "/") || strings.HasPrefix(to.Path, "//") || strings.Contains(to.Path, `\`) {
		to = &url.URL{Path: "/"}
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, to.RequestURI(), http.StatusSeeOther)
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// password signs a local account in with its username and password.
func (a API) password(w http.ResponseWriter, r *http.Request) {
	var body credentials
	if plugin.Decode(w, r, &body) && plugin.Respond(w, signInError(a.Auth.SignInWithPassword(w, r, body.Username, body.Password)), "") {
		w.WriteHeader(http.StatusNoContent)
	}
}

// setUp makes local sign-in's first administrator, once.
func (a API) setUp(w http.ResponseWriter, r *http.Request) {
	var body credentials
	if plugin.Decode(w, r, &body) && plugin.Respond(w, signInError(a.Auth.SetUp(w, r, body.Username, body.Password)), "") {
		w.WriteHeader(http.StatusNoContent)
	}
}

type passwordChange struct {
	Current  string `json:"current"`
	Password string `json:"password"`
}

// changePassword replaces the account's own local password.
func (a API) changePassword(ctx context.Context, account store.Account, in passwordChange) (plugin.None, error) {
	ended, err := a.Auth.ChangePassword(ctx, account.ID, sessionOf(ctx).Key, in.Current, in.Password)
	if err != nil {
		return plugin.None{}, signInError(err)
	}
	a.sessionsEnded(account.ID, ended)
	return plugin.None{}, nil
}

type usernameChange struct {
	Current  string `json:"current"`
	Username string `json:"username"`
}

// changeUsername renames the username the account signs in with, behind its current password.
func (a API) changeUsername(ctx context.Context, account store.Account, in usernameChange) (plugin.None, error) {
	if err := a.Auth.ChangeUsername(ctx, account.ID, in.Current, in.Username); err != nil {
		return plugin.None{}, signInError(err)
	}
	a.notifyAccess(ctx, store.AccountChanged, account.ID, "")
	return plugin.None{}, nil
}

func signInError(err error) error {
	switch {
	case errors.Is(err, auth.ErrWrongPassword):
		return plugin.Refuse(http.StatusUnauthorized, err.Error())
	case errors.Is(err, auth.ErrTooManyTries):
		return plugin.Refuse(http.StatusTooManyRequests, err.Error())
	case errors.Is(err, auth.ErrCode), errors.Is(err, auth.ErrShortPassword), errors.Is(err, auth.ErrLongPassword), errors.Is(err, auth.ErrUsername):
		return plugin.ToolError{Message: err.Error()}
	case errors.Is(err, store.ErrSetUp), errors.Is(err, store.ErrUsernameTaken):
		return plugin.Refuse(http.StatusConflict, err.Error())
	}
	return err
}
