package auth

import (
	"crypto/subtle"
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const loginCookie = "studio_oidc"

func (s *Service) Login(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	native := query.Has("redirect_uri")
	if native && !s.nativeLogin(query) {
		http.Error(w, "Native sign-in is not allowed", http.StatusBadRequest)
		return
	}
	if s.local && native {
		account, err := s.db.Account(r.Context(), "local", "Studio")
		if err != nil {
			http.Error(w, "Could not start session", http.StatusInternalServerError)
			return
		}
		s.redirectNative(w, r, account, query.Get("code_challenge"))
		return
	}
	if s.local {
		if _, err := s.Authenticate(w, r); err != nil {
			http.Error(w, "Could not start session", http.StatusInternalServerError)
			return
		}
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	state, nonce, verifier := oauth2.GenerateVerifier(), oauth2.GenerateVerifier(), oauth2.GenerateVerifier()
	parts := []string{state, nonce, verifier}
	if native {
		parts = append(parts, query.Get("code_challenge"))
	}
	s.cookie(w, loginCookie, strings.Join(parts, "."), 600)
	http.Redirect(w, r, s.oauth.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), http.StatusSeeOther)
}

func (s *Service) Callback(w http.ResponseWriter, r *http.Request) {
	if s.verifier == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	denied := "Could not sign in with OpenID Connect"
	cookie, err := r.Cookie(loginCookie)
	s.cookie(w, loginCookie, "", -1)
	if err != nil {
		http.Error(w, denied, http.StatusUnauthorized)
		return
	}
	parts := strings.Split(cookie.Value, ".")
	query := r.URL.Query()
	if len(parts) < 3 || len(parts) > 4 || subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(parts[0])) != 1 || query.Get("code") == "" {
		http.Error(w, denied, http.StatusUnauthorized)
		return
	}
	ctx := oidc.ClientContext(r.Context(), s.client)
	token, err := s.oauth.Exchange(ctx, query.Get("code"), oauth2.VerifierOption(parts[2]))
	if err != nil {
		http.Error(w, denied, http.StatusUnauthorized)
		return
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := s.verifier.Verify(ctx, raw)
	if err != nil || id.Nonce != parts[1] || id.Subject == "" {
		http.Error(w, denied, http.StatusUnauthorized)
		return
	}
	var claims struct {
		Name     string `json:"name"`
		Username string `json:"preferred_username"`
	}
	if err := id.Claims(&claims); err != nil {
		http.Error(w, denied, http.StatusUnauthorized)
		return
	}
	name := claims.Name
	if name == "" {
		name = claims.Username
	}
	if name == "" {
		name = id.Subject
	}
	account, err := s.db.SignIn(ctx, s.Identity(id.Subject), name, id.Subject == s.adminSubject)
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, denied, http.StatusForbidden)
		return
	}
	if err == nil && len(parts) == 4 {
		s.redirectNative(w, r, account, parts[3])
		return
	}
	if err == nil {
		if old, cookieErr := r.Cookie(sessionCookie); cookieErr == nil {
			err = s.db.DeleteSession(ctx, hash(old.Value))
		}
	}
	if err == nil {
		_, err = s.start(w, r, account)
	}
	if err != nil {
		http.Error(w, "Could not start session", http.StatusInternalServerError)
		return
	}
	http.Redirect(w, r, "/", http.StatusSeeOther)
}
