package auth

import (
	"context"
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

const codeAge = time.Minute

// ErrCode rejects a native sign-in code that is unknown, expired, already used or
// fails its PKCE proof.
var ErrCode = errors.New("invalid sign-in code")

type grant struct {
	account   store.Account
	challenge string
	expires   time.Time
}

func (s *Service) nativeLogin(query url.Values) bool {
	challenge, err := base64.RawURLEncoding.DecodeString(query.Get("code_challenge"))
	return s.allowed(query.Get("redirect_uri")) && query.Get("code_challenge_method") == "S256" &&
		err == nil && len(challenge) == sha256.Size
}

func (s *Service) allowed(redirect string) bool {
	for _, uri := range s.native {
		if prefix, ok := strings.CutSuffix(uri, "*"); redirect == uri || ok && strings.HasPrefix(redirect, prefix) {
			return true
		}
	}
	return false
}

// nativeRedirect sends the app back to its redirect URI with query values.
func nativeRedirect(w http.ResponseWriter, r *http.Request, redirect string, values url.Values) {
	separator := "?"
	if strings.Contains(redirect, "?") {
		separator = "&"
	}
	http.Redirect(w, r, redirect+separator+values.Encode(), http.StatusSeeOther)
}

// nativeError reports a failed sign-in to the app so its authentication sheet closes.
func nativeError(w http.ResponseWriter, r *http.Request, redirect, code, description string) {
	nativeRedirect(w, r, redirect, url.Values{"error": {code}, "error_description": {description}})
}

// redirectNative hands the app a single-use code instead of a session cookie.
func (s *Service) redirectNative(w http.ResponseWriter, r *http.Request, redirect string, account store.Account, challenge string) {
	code := oauth2.GenerateVerifier()
	now := time.Now()
	s.mu.Lock()
	for key, g := range s.codes {
		if now.After(g.expires) {
			delete(s.codes, key)
		}
	}
	s.codes[hash(code)] = grant{account: account, challenge: challenge, expires: now.Add(codeAge)}
	s.mu.Unlock()
	nativeRedirect(w, r, redirect, url.Values{"code": {code}})
}

// Redeem consumes a native sign-in code and returns a new session token.
func (s *Service) Redeem(ctx context.Context, code, verifier string) (string, error) {
	key := hash(code)
	s.mu.Lock()
	g, ok := s.codes[key]
	delete(s.codes, key)
	s.mu.Unlock()
	proof := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(proof[:])
	if !ok || time.Now().After(g.expires) || subtle.ConstantTimeCompare([]byte(challenge), []byte(g.challenge)) != 1 {
		return "", ErrCode
	}
	token, _, err := s.session(ctx, g.account)
	return token, err
}
