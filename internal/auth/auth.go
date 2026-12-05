package auth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"sync"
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
	native       []string
	local        bool
	secure       bool
	client       *http.Client
	oauth        oauth2.Config
	verifier     *oidc.IDTokenVerifier
	mu           sync.Mutex
	codes        map[string]grant
}

type Session struct {
	Account store.Account
	Key     string
}

func New(ctx context.Context, db *store.Store, cfg config.Auth, publicURL string) (*Service, error) {
	s := &Service{db: db, issuer: cfg.Issuer, adminSubject: cfg.AdminSubject, native: cfg.NativeRedirectURIs,
		secure: strings.HasPrefix(publicURL, "https://"), codes: map[string]grant{}}
	if cfg.Mode == "single-user" {
		_, err := db.Account(ctx, "local", "Studio")
		s.local = true
		return s, err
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

// Bearer reports whether r authenticates with a bearer token and carries no session
// cookie, so it needs no cross-site request protection.
func Bearer(r *http.Request) bool {
	_, err := r.Cookie(sessionCookie)
	_, ok := bearer(r)
	return ok && err != nil
}

func bearer(r *http.Request) (string, bool) {
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	return token, ok && strings.EqualFold(scheme, "Bearer") && token != ""
}

func credential(r *http.Request) string {
	if token, ok := bearer(r); ok {
		return token
	}
	if cookie, err := r.Cookie(sessionCookie); err == nil {
		return cookie.Value
	}
	return ""
}

func (s *Service) Authenticate(w http.ResponseWriter, r *http.Request) (Session, error) {
	if token := credential(r); token != "" {
		key := hash(token)
		account, err := s.db.Session(r.Context(), key)
		if err == nil && account.Local == s.local {
			return Session{Account: account, Key: key}, nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return Session{}, err
		}
	}
	// A bearer client never takes a cookie, so only browsers get a single-user session.
	if _, ok := bearer(r); !s.local || ok {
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
	// A request may carry both a bearer token and a cookie; sign out of both.
	token, _ := bearer(r)
	tokens := []string{token}
	if cookie, err := r.Cookie(sessionCookie); err == nil {
		tokens = append(tokens, cookie.Value)
	}
	for _, token := range tokens {
		if token == "" {
			continue
		}
		if err := s.db.DeleteSession(r.Context(), hash(token)); err != nil {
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
	if token := credential(r); token != "" {
		return hash(token)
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
	}
	return s.issuer + " " + subject
}
