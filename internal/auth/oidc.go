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
			nativeError(w, r, query.Get("redirect_uri"), "server_error", "Could not start session")
			return
		}
		s.redirectNative(w, r, query.Get("redirect_uri"), account, query.Get("code_challenge"))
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
	state, nonce, verifier := oauth2.GenerateVerifier(), oauth2.GenerateVerifier(), oauth2.GenerateVerifier()
	if native {
		state += "~" + base64.RawURLEncoding.EncodeToString([]byte(query.Get("redirect_uri")))
	}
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
	query := r.URL.Query()
	// A native state names its redirect, so failures without the login cookie still return
	// to the app. A forged state can only send an error to an allowed redirect; success
	// needs the state to match the cookie.
	var redirect string
	if _, encoded, ok := strings.Cut(query.Get("state"), "~"); ok {
		if raw, err := base64.RawURLEncoding.DecodeString(encoded); err == nil && s.allowed(string(raw)) {
			redirect = string(raw)
		}
	}
	// The browser app learns the outcome as failed, refused (no approved account) or unavailable.
	fail := func(result, code, message string) {
		if redirect != "" {
			nativeError(w, r, redirect, code, message)
		} else {
			signInResult(w, r, result)
		}
	}
	cookie, err := r.Cookie(loginCookie)
	s.cookie(w, loginCookie, "", -1)
	if err != nil {
		fail("failed", "access_denied", denied)
		return
	}
	parts := strings.Split(cookie.Value, ".")
	want := 3
	if redirect != "" {
		want = 4
	}
	if len(parts) != want || subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(parts[0])) != 1 || query.Get("code") == "" {
		fail("failed", "access_denied", denied)
		return
	}
	ctx := oidc.ClientContext(r.Context(), s.client)
	token, err := s.oauth.Exchange(ctx, query.Get("code"), oauth2.VerifierOption(parts[2]))
	if err != nil {
		fail("failed", "access_denied", denied)
		return
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := s.verifier.Verify(ctx, raw)
	if err != nil || id.Nonce != parts[1] || id.Subject == "" {
		fail("failed", "access_denied", denied)
		return
	}
	var claims struct {
		Name     string `json:"name"`
		Username string `json:"preferred_username"`
	}
	if err := id.Claims(&claims); err != nil {
		fail("failed", "access_denied", denied)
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
		fail("refused", "access_denied", denied)
		return
	}
	if err != nil && redirect != "" {
		fail("unavailable", "server_error", "Could not start session")
		return
	}
	if err == nil && redirect != "" {
		s.redirectNative(w, r, redirect, account, parts[3])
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
		signInResult(w, r, "unavailable")
		return
	}
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

// signInResult returns the browser to the app on Studio's own origin with how sign-in ended.
func signInResult(w http.ResponseWriter, r *http.Request, result string) {
	http.Redirect(w, r, "/?sign-in="+result, http.StatusSeeOther)
}
