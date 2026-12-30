package auth

import (
	"crypto/subtle"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"golang.org/x/oauth2"
)

const loginCookie = "studio_oidc"

func (s *Service) Login(w http.ResponseWriter, r *http.Request) {
	// Local sign-in asks on Studio's own page.
	if s.mode == "local" {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	if s.local {
		if _, err := s.Authenticate(w, r); err != nil {
			signInResult(w, r, "unavailable")
			return
		}
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	oauth, _, err := s.signOn(r.Context())
	if err != nil {
		slog.Warn("Single sign-on isn't answering", "error", err)
		signInResult(w, r, "unavailable")
		return
	}
	state, nonce, verifier := oauth2.GenerateVerifier(), oauth2.GenerateVerifier(), oauth2.GenerateVerifier()
	s.cookie(w, loginCookie, strings.Join([]string{state, nonce, verifier}, "."), 600)
	http.Redirect(w, r, oauth.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), http.StatusSeeOther)
}

func (s *Service) Callback(w http.ResponseWriter, r *http.Request) {
	if s.mode != "oidc" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	query := r.URL.Query()
	cookie, err := r.Cookie(loginCookie)
	s.cookie(w, loginCookie, "", -1)
	if err != nil {
		signInResult(w, r, "failed")
		return
	}
	parts := strings.Split(cookie.Value, ".")
	if len(parts) != 3 || subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(parts[0])) != 1 || query.Get("code") == "" {
		signInResult(w, r, "failed")
		return
	}
	ctx := oidc.ClientContext(r.Context(), s.client)
	oauth, verifier, err := s.signOn(ctx)
	if err != nil {
		slog.Warn("Single sign-on isn't answering", "error", err)
		signInResult(w, r, "unavailable")
		return
	}
	token, err := oauth.Exchange(ctx, query.Get("code"), oauth2.VerifierOption(parts[2]))
	if err != nil {
		signInResult(w, r, "failed")
		return
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := verifier.Verify(ctx, raw)
	if err != nil || id.Nonce != parts[1] || id.Subject == "" {
		signInResult(w, r, "failed")
		return
	}
	var claims struct {
		Name     string `json:"name"`
		Username string `json:"preferred_username"`
	}
	if err := id.Claims(&claims); err != nil {
		signInResult(w, r, "failed")
		return
	}
	admin := s.adminSubject != "" && id.Subject == s.adminSubject
	if !admin && s.adminGroup != "" {
		var groups struct {
			Groups []string `json:"groups"`
		}
		if err := id.Claims(&groups); err != nil {
			signInResult(w, r, "failed")
			return
		}
		admin = slices.Contains(groups.Groups, s.adminGroup)
	}
	name := claims.Name
	if name == "" {
		name = claims.Username
	}
	if name == "" {
		name = id.Subject
	}
	account, err := s.db.Accounts.SignIn(ctx, s.Identity(id.Subject), name, admin)
	if errors.Is(err, sql.ErrNoRows) {
		signInResult(w, r, "refused")
		return
	}
	if err == nil {
		if old, cookieErr := r.Cookie(sessionCookie); cookieErr == nil {
			err = s.db.Accounts.DeleteSession(ctx, accounts.TokenHash(old.Value))
		}
	}
	if err == nil {
		_, err = s.start(w, r, account)
	}
	if err != nil {
		signInResult(w, r, "unavailable")
		return
	}
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

// signInResult returns the browser to the app on Studio's own origin with how sign-in ended.
func signInResult(w http.ResponseWriter, r *http.Request, result string) {
	http.Redirect(w, r, "/?sign-in="+result, http.StatusSeeOther)
}
