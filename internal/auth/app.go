package auth

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"golang.org/x/oauth2"
)

// appRedirect is where single sign-on returns to the native app, whichever Studio it signs in to.
const appRedirect = "com.excloo.studio://sign-in"

// appState ends the state of a sign-in the app started, so one that lost its cookie still returns there.
const appState = "~app"

const codeAge = time.Minute

// ErrCode refuses a sign-in code that is unknown, expired, used or without its proof.
var ErrCode = errors.New("That sign-in has expired. Try again.")

// grant is a finished single sign-on the app has yet to collect a session for.
type grant struct {
	account   store.Account
	challenge string
	expires   time.Time
}

// TokenRequest is how the native app signs in: with a single sign-on code and its PKCE verifier, a
// username and password, or nothing in single-user mode.
type TokenRequest struct {
	Code         string `json:"code,omitempty"`
	CodeVerifier string `json:"codeVerifier,omitempty"`
	Username     string `json:"username,omitempty"`
	Password     string `json:"password,omitempty"`
}

// Token signs the native app in and returns its session's token, which it sends as a bearer token,
// or as the session cookie to open Studio's own pages.
func (s *Service) Token(r *http.Request, in TokenRequest) (string, error) {
	var account store.Account
	var err error
	switch {
	case s.local:
		account, err = s.db.Account(r.Context(), "local", "Studio")
	case in.Code != "":
		account, err = s.redeem(in.Code, in.CodeVerifier)
	default:
		account, err = s.checkPassword(r.Context(), in.Username, in.Password)
	}
	if err != nil {
		return "", err
	}
	token, _, err := s.session(r, account)
	return token, err
}

func validChallenge(challenge string) bool {
	raw, err := base64.RawURLEncoding.DecodeString(challenge)
	return err == nil && len(raw) == sha256.Size
}

// grantCode returns the app a single-use code in place of a session cookie.
func (s *Service) grantCode(w http.ResponseWriter, r *http.Request, account store.Account, challenge string) {
	code, now := oauth2.GenerateVerifier(), time.Now()
	s.granting.Lock()
	for key, g := range s.grants {
		if now.After(g.expires) {
			delete(s.grants, key)
		}
	}
	s.grants[store.TokenHash(code)] = grant{account, challenge, now.Add(codeAge)}
	s.granting.Unlock()
	http.Redirect(w, r, appRedirect+"?"+url.Values{"code": {code}}.Encode(), http.StatusSeeOther)
}

func (s *Service) redeem(code, verifier string) (store.Account, error) {
	key := store.TokenHash(code)
	s.granting.Lock()
	g, ok := s.grants[key]
	delete(s.grants, key)
	s.granting.Unlock()
	if !ok || time.Now().After(g.expires) || subtle.ConstantTimeCompare([]byte(oauth2.S256ChallengeFromVerifier(verifier)), []byte(g.challenge)) != 1 {
		return store.Account{}, ErrCode
	}
	return g.account, nil
}

// credential is the session token a request signs in with, and whether the app sent it. A cookie comes
// first, as Radiance's dashboard sends a bearer token of its own beside it.
func credential(r *http.Request) (token string, app bool) {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		return cookie.Value, false
	}
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" {
		return "", false
	}
	return token, true
}
