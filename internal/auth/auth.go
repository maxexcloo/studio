package auth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/store"
	"golang.org/x/oauth2"
)

const sessionCookie = "studio_session"
const sessionAge = 30 * 24 * time.Hour

type Service struct {
	db           *store.Store
	adminSubject string
	issuer       string
	// mode is single-user, local or oidc; local means the single-user account.
	mode     string
	local    bool
	secure   bool
	client   *http.Client
	oauth    oauth2.Config
	verifier *oidc.IDTokenVerifier
}

type Session struct {
	Account store.Account
	Key     string
}

func New(ctx context.Context, db *store.Store, cfg config.Auth, publicURL string) (*Service, error) {
	s := &Service{db: db, issuer: cfg.Issuer, adminSubject: cfg.AdminSubject,
		secure: strings.HasPrefix(publicURL, "https://")}
	s.mode = cfg.Mode
	switch cfg.Mode {
	case "single-user":
		_, err := db.Account(ctx, "local", "Studio")
		s.local = true
		return s, err
	case "local":
		return s, nil
	}
	s.client = &http.Client{Timeout: 10 * time.Second}
	provider, err := oidc.NewProvider(oidc.ClientContext(ctx, s.client), cfg.Issuer)
	if err != nil {
		return nil, err
	}
	s.verifier = provider.Verifier(&oidc.Config{ClientID: cfg.ClientID})
	s.oauth = oauth2.Config{
		ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret, Endpoint: provider.Endpoint(),
		RedirectURL: strings.TrimRight(publicURL, "/") + "/api/auth/callback",
		Scopes:      []string{oidc.ScopeOpenID, "profile"},
	}
	return s, nil
}

func (s *Service) Authenticate(w http.ResponseWriter, r *http.Request) (Session, error) {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		key := hash(cookie.Value)
		account, err := s.db.Session(r.Context(), key)
		if err == nil && account.Local == s.local {
			return Session{Account: account, Key: key}, nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return Session{}, err
		}
	}
	if !s.local {
		return Session{}, sql.ErrNoRows
	}
	account, err := s.db.Account(r.Context(), "local", "Studio")
	if err != nil {
		return Session{}, err
	}
	return s.start(w, r, account)
}

func (s *Service) Active(ctx context.Context, session Session) bool {
	a, err := s.db.Session(ctx, session.Key)
	return err == nil && a.Local == s.local
}

func (s *Service) Logout(w http.ResponseWriter, r *http.Request) error {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		if err := s.db.DeleteSession(r.Context(), hash(cookie.Value)); err != nil {
			return err
		}
	}
	s.cookie(w, sessionCookie, "", -1)
	return nil
}

func (s *Service) session(ctx context.Context, account store.Account) (token, key string, err error) {
	token = oauth2.GenerateVerifier()
	key = hash(token)
	return token, key, s.db.SaveSession(ctx, account.ID, key, time.Now().Add(sessionAge))
}

func (s *Service) start(w http.ResponseWriter, r *http.Request, account store.Account) (Session, error) {
	token, key, err := s.session(r.Context(), account)
	if err != nil {
		return Session{}, err
	}
	s.cookie(w, sessionCookie, token, int(sessionAge.Seconds()))
	return Session{Account: account, Key: key}, nil
}

func (s *Service) cookie(w http.ResponseWriter, name, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: "/", HttpOnly: true, Secure: s.secure,
		SameSite: http.SameSiteLaxMode, MaxAge: maxAge,
	})
}

func hash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func (s *Service) SessionKey(r *http.Request) string {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		return hash(cookie.Value)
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
		return "user " + subject
	}
	return s.issuer + " " + subject
}
