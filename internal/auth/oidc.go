package auth

import (
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/maxexcloo/studio/internal/store"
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
			signInResult(w, r, "/", "unavailable")
			return
		}
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	state, nonce, verifier := oauth2.GenerateVerifier(), oauth2.GenerateVerifier(), oauth2.GenerateVerifier()
	back := base64.RawURLEncoding.EncodeToString([]byte(returnPath(r.URL.Query().Get("return"))))
	s.cookie(w, loginCookie, strings.Join([]string{state, nonce, verifier, back}, "."), 600)
	http.Redirect(w, r, s.oauth.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), http.StatusSeeOther)
}

func (s *Service) Callback(w http.ResponseWriter, r *http.Request) {
	if s.verifier == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	query := r.URL.Query()
	cookie, err := r.Cookie(loginCookie)
	s.cookie(w, loginCookie, "", -1)
	if err != nil {
		signInResult(w, r, "/", "failed")
		return
	}
	parts := strings.Split(cookie.Value, ".")
	if len(parts) != 4 || subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(parts[0])) != 1 || query.Get("code") == "" {
		signInResult(w, r, "/", "failed")
		return
	}
	back, _ := base64.RawURLEncoding.DecodeString(parts[3])
	to := returnPath(string(back))
	ctx := oidc.ClientContext(r.Context(), s.client)
	token, err := s.oauth.Exchange(ctx, query.Get("code"), oauth2.VerifierOption(parts[2]))
	if err != nil {
		signInResult(w, r, to, "failed")
		return
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := s.verifier.Verify(ctx, raw)
	if err != nil || id.Nonce != parts[1] || id.Subject == "" {
		signInResult(w, r, to, "failed")
		return
	}
	var claims struct {
		Name     string `json:"name"`
		Username string `json:"preferred_username"`
	}
	if err := id.Claims(&claims); err != nil {
		signInResult(w, r, to, "failed")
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
		signInResult(w, r, to, "refused")
		return
	}
	if err == nil {
		if old, cookieErr := r.Cookie(sessionCookie); cookieErr == nil {
			err = s.db.DeleteSession(ctx, store.TokenHash(old.Value))
		}
	}
	if err == nil {
		_, err = s.start(w, r, account)
	}
	if err != nil {
		signInResult(w, r, to, "unavailable")
		return
	}
	http.Redirect(w, r, to, http.StatusSeeOther)
}

// returnPath is where sign-in sends the browser back to: a path on Studio's own origin, else its root.
func returnPath(p string) string {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, "\\\r\n") {
		return "/"
	}
	return p
}

// signInResult returns the browser to the app on Studio's own origin with how sign-in ended.
func signInResult(w http.ResponseWriter, r *http.Request, to, result string) {
	http.Redirect(w, r, to+"?sign-in="+result, http.StatusSeeOther)
}
