// Package auth is who a request comes from and how they signed in: with a password, by single sign-on, or as the
// one person of a single-user Studio, with the sessions and cookies that remember it.
package auth

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"golang.org/x/oauth2"
)

const sessionCookie = "studio_session"

// A session lasts until the person signs out. Each use is noted, and the cookie sent again, at
// most hourly; browsers keep a cookie 400 days at most, counted from when it was last sent.
const (
	cookieAge    = 400 * 24 * time.Hour
	sessionTouch = time.Hour
	touchWait    = 250 * time.Millisecond
)

type Service struct {
	db           *store.Store
	adminSubject string
	adminGroup   string
	issuer       string
	// mode is single-user, local or oidc; local means the single-user account.
	mode  string
	local bool
	// localID is the single-user account's.
	localID int64
	// passwords lets an administrator with a password sign in beside single sign-on.
	passwords bool
	secure    bool
	client    *http.Client
	oauth     oauth2.Config
	// finding guards provider, read from the issuer once it answers.
	finding  sync.Mutex
	provider *oidc.Provider
	// failures holds each username's wrong passwords in a row, guarded by checking.
	failures map[string]failure
	sessions sessions
	// touchWait is how long a request waits to note its session's use.
	touchWait time.Duration
}

// Session is who a request is from. Its Key is empty for one to single-user Studio that keeps no session.
type Session struct {
	Account accounts.Account
	Key     string
}

func New(ctx context.Context, db *store.Store, cfg config.Auth, publicURL string) (*Service, error) {
	s := &Service{db: db, failures: map[string]failure{}, touchWait: touchWait, issuer: cfg.Issuer, adminSubject: cfg.AdminSubject, adminGroup: cfg.AdminGroup,
		secure: strings.HasPrefix(publicURL, "https://")}
	s.mode, s.passwords = cfg.Mode, cfg.Mode == "oidc" && cfg.PasswordSignIn
	switch cfg.Mode {
	case "single-user":
		account, err := db.Accounts.Account(ctx, "local", "Studio")
		s.local, s.localID = true, account.ID
		return s, err
	case "local":
		return s, nil
	}
	s.client = &http.Client{Timeout: 10 * time.Second}
	scopes := []string{oidc.ScopeOpenID, "profile"}
	if cfg.AdminGroup != "" {
		scopes = append(scopes, "groups")
	}
	s.oauth = oauth2.Config{
		ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret,
		RedirectURL: strings.TrimRight(publicURL, "/") + "/api/auth/callback",
		Scopes:      scopes,
	}
	// Those signed in need no provider, so Studio starts without it and asks again at a sign-in.
	if _, _, err := s.signOn(ctx); err != nil {
		slog.Warn("Single sign-on isn't answering; Studio tries again when someone signs in", "error", err)
	}
	return s, nil
}

// signOn is what a sign-in through the provider needs, asking the issuer for it until it answers.
func (s *Service) signOn(ctx context.Context) (oauth2.Config, *oidc.IDTokenVerifier, error) {
	s.finding.Lock()
	defer s.finding.Unlock()
	if s.provider == nil {
		provider, err := oidc.NewProvider(oidc.ClientContext(ctx, s.client), s.issuer)
		if err != nil {
			return oauth2.Config{}, nil, err
		}
		s.provider = provider
	}
	oauth := s.oauth
	oauth.Endpoint = s.provider.Endpoint()
	return oauth, s.provider.Verifier(&oidc.Config{ClientID: oauth.ClientID}), nil
}

func (s *Service) Authenticate(w http.ResponseWriter, r *http.Request) (Session, error) {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		key := accounts.TokenHash(cookie.Value)
		account, used, err := s.sessions.read(r.Context(), s.db, key)
		if err == nil && account.Local == s.local {
			if time.Since(used) > sessionTouch && s.touch(r.Context(), key) {
				s.cookie(w, sessionCookie, cookie.Value, int(cookieAge.Seconds()))
			}
			return Session{Account: account, Key: key}, nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return Session{}, err
		}
	}
	if !s.local {
		return Session{}, sql.ErrNoRows
	}
	account, err := s.db.Accounts.EnabledAccount(r.Context(), s.localID)
	if err != nil {
		return Session{}, err
	}
	// A script that keeps no cookies would leave a session behind with every request.
	if !opensPage(r) {
		return Session{Account: account}, nil
	}
	return s.start(w, r, account)
}

// touch notes that a session was used now, and reports whether it could. A write under way may hold the
// database for many seconds, and noting a use isn't worth keeping every request of a page waiting for it, so
// one that can't be noted soon is left to the session's next request.
func (s *Service) touch(ctx context.Context, key string) bool {
	ctx, cancel := context.WithTimeout(ctx, s.touchWait)
	defer cancel()
	if err := s.db.Accounts.TouchSession(ctx, key); err != nil {
		slog.Warn("A session's use wasn't noted; its next request tries again", "error", err)
		return false
	}
	s.sessions.forget(key)
	return true
}

// Open starts single-user Studio's session as a browser opens one of its pages. Without one the page works
// all the same.
func (s *Service) Open(w http.ResponseWriter, r *http.Request) {
	if !s.local || !opensPage(r) {
		return
	}
	if _, err := s.Authenticate(w, r); err != nil {
		slog.Warn("Start a session", "error", err)
	}
}

// opensPage reports whether a browser is opening a page, rather than a page or a script asking for something.
func opensPage(r *http.Request) bool {
	if mode := r.Header.Get("Sec-Fetch-Mode"); mode != "" {
		return mode == "navigate"
	}
	// A browser leaves that out at an address it doesn't trust.
	return strings.Contains(r.Header.Get("Accept"), "text/html")
}

// Active reads the session itself, or the account of one that keeps none, as an open page asks it only now and then to learn it has ended.
func (s *Service) Active(ctx context.Context, session Session) bool {
	if session.Key == "" {
		a, err := s.db.Accounts.EnabledAccount(ctx, session.Account.ID)
		return err == nil && a.Local && s.local
	}
	a, _, err := s.db.Accounts.Session(ctx, session.Key)
	return err == nil && a.Local == s.local
}

func (s *Service) Logout(w http.ResponseWriter, r *http.Request) error {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		key := accounts.TokenHash(cookie.Value)
		if err := s.db.Accounts.DeleteSession(r.Context(), key); err != nil {
			return err
		}
	}
	s.cookie(w, sessionCookie, "", -1)
	return nil
}

func (s *Service) session(r *http.Request, account accounts.Account) (token, key string, err error) {
	token = oauth2.GenerateVerifier()
	key = accounts.TokenHash(token)
	userAgent := r.UserAgent()
	return token, key, s.db.Accounts.SaveSession(r.Context(), account.ID, key, userAgent[:min(len(userAgent), 512)])
}

func (s *Service) start(w http.ResponseWriter, r *http.Request, account accounts.Account) (Session, error) {
	token, key, err := s.session(r, account)
	if err != nil {
		return Session{}, err
	}
	s.cookie(w, sessionCookie, token, int(cookieAge.Seconds()))
	return Session{Account: account, Key: key}, nil
}

func (s *Service) cookie(w http.ResponseWriter, name, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: "/", HttpOnly: true, Secure: s.secure,
		SameSite: http.SameSiteLaxMode, MaxAge: maxAge,
	})
}

func (s *Service) SessionKey(r *http.Request) string {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		return accounts.TokenHash(cookie.Value)
	}
	return ""
}

// Identity is the stored identity for an OIDC subject. Single-user mode keeps accounts under
// "local", where no one can sign in as them, so they serve local development and tests.
func (s *Service) Identity(subject string) string {
	switch {
	case subject == "":
		return ""
	case s.local:
		return "local " + subject
	case s.mode == "local":
		return PasswordIdentity(subject)
	}
	return s.issuer + " " + subject
}
