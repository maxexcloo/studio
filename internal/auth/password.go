package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"golang.org/x/crypto/bcrypt"
)

const minPassword = 8

// MaxUsername bounds a local username, in bytes.
const MaxUsername = 64

// Local sign-in's failures; a wrong username or password is one error, so neither is revealed.
var (
	ErrWrongPassword = errors.New("That username and password don't match")
	ErrShortPassword = fmt.Errorf("Choose a password of at least %d characters", minPassword)
	ErrLongPassword  = errors.New("Choose a password of at most 72 bytes")
	ErrUsername      = errors.New("Choose a username of letters, digits, dots, dashes or underscores")
	ErrTooManyTries  = errors.New("Too many wrong passwords. Try again later.")
)

// checking runs password checks one at a time, so guesses can't run in parallel, and guards each
// Service's failures.
var checking sync.Mutex

type failure struct {
	count int
	until time.Time
}

// failed counts a wrong password for name. From the fifth in a row, the username refuses sign-in
// for a minute, doubling with each one after up to an hour; the right password clears the count.
func (s *Service) failed(name string, now time.Time) {
	if len(s.failures) > 10000 {
		for key, f := range s.failures {
			if now.After(f.until) {
				delete(s.failures, key)
			}
		}
	}
	f := s.failures[name]
	f.count++
	if f.count >= 5 {
		f.until = now.Add(min(time.Minute<<min(f.count-5, 6), time.Hour))
	}
	s.failures[name] = f
}

// PasswordCost and WrongPasswordDelay are bcrypt's work factor and the pause after a wrong
// password. Tests lower them so password checks don't dominate test suites.
var (
	PasswordCost       = bcrypt.DefaultCost
	WrongPasswordDelay = time.Second
)

// dummyHash is compared against when an account does not exist, so missing accounts take the same
// bcrypt work as existing ones.
var dummyHash = sync.OnceValue(func() []byte {
	hash, _ := bcrypt.GenerateFromPassword([]byte("studio-dummy-password"), PasswordCost)
	return hash
})

// sleep pauses for d or until ctx is cancelled.
func sleep(ctx context.Context, d time.Duration) {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}

// Hash is a password's bcrypt hash, refusing one too short or longer than bcrypt's 72-byte limit.
func Hash(password string) (string, error) {
	if len([]rune(password)) < minPassword {
		return "", ErrShortPassword
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), PasswordCost)
	if errors.Is(err, bcrypt.ErrPasswordTooLong) {
		return "", ErrLongPassword
	}
	return string(hash), err
}

// Username checks a local username, which signs in in any case.
func Username(name string) (string, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" || len(name) > MaxUsername || strings.ContainsFunc(name, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '-' || r == '_')
	}) {
		return "", ErrUsername
	}
	return name, nil
}

// NeedsSetUp reports whether local sign-in still needs its first administrator.
func (s *Service) NeedsSetUp(ctx context.Context) (bool, error) {
	if s.mode != "local" {
		return false, nil
	}
	return s.db.NeedsSetUp(ctx)
}

// PasswordIdentity is the stored identity of an account that signs in with a password.
func PasswordIdentity(name string) string { return "user " + name }

// CreateAdmin makes the first administrator who signs in with a password, once.
func CreateAdmin(ctx context.Context, db *store.Store, username, password string) (store.Account, error) {
	name, err := Username(username)
	if err != nil {
		return store.Account{}, err
	}
	hash, err := Hash(password)
	if err != nil {
		return store.Account{}, err
	}
	return db.SetUp(ctx, PasswordIdentity(name), name, hash)
}

// SetUp makes local sign-in's first administrator and signs them in.
func (s *Service) SetUp(w http.ResponseWriter, r *http.Request, username, password string) error {
	if s.mode != "local" {
		return store.ErrSetUp
	}
	account, err := CreateAdmin(r.Context(), s.db, username, password)
	if err == nil {
		if prev := s.SessionKey(r); prev != "" {
			_ = s.db.DeleteSession(r.Context(), prev)
		}
		_, err = s.start(w, r, account)
	}
	return err
}

// SignInWithPassword signs a local account in or, beside single sign-on, an administrator with a
// password. A wrong username or password waits a second, and from the fifth in a row the username
// refuses sign-in for a while (failed).
func (s *Service) SignInWithPassword(w http.ResponseWriter, r *http.Request, username, password string) error {
	account, err := s.checkPassword(r.Context(), username, password)
	if err != nil {
		return err
	}
	if prev := s.SessionKey(r); prev != "" {
		_ = s.db.DeleteSession(r.Context(), prev)
	}
	_, err = s.start(w, r, account)
	return err
}

// checkPassword is the account a username and password sign in to.
func (s *Service) checkPassword(ctx context.Context, username, password string) (store.Account, error) {
	if s.mode != "local" && !s.passwords {
		return store.Account{}, ErrWrongPassword
	}
	checking.Lock()
	name, _ := Username(username)
	if time.Now().Before(s.failures[name].until) {
		checking.Unlock()
		return store.Account{}, ErrTooManyTries
	}
	account, hash, err := s.db.PasswordAccount(ctx, PasswordIdentity(name))
	switch {
	case errors.Is(err, sql.ErrNoRows), err == nil && hash == "":
		_ = bcrypt.CompareHashAndPassword(dummyHash(), []byte(password))
		err = ErrWrongPassword
	case err == nil:
		if bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil || s.passwords && account.Role != store.Administrator {
			err = ErrWrongPassword
		}
	}
	switch {
	case errors.Is(err, ErrWrongPassword):
		s.failed(name, time.Now())
	case err == nil:
		delete(s.failures, name)
	}
	checking.Unlock()
	if errors.Is(err, ErrWrongPassword) {
		sleep(ctx, WrongPasswordDelay)
	}
	return account, err
}

// HasPassword reports whether an account signs in with a password.
func (s *Service) HasPassword(ctx context.Context, account int64) (bool, error) {
	hash, err := s.db.PasswordHash(ctx, account)
	return hash != "", err
}

// confirm checks an account's current password before a change to how it signs in. A wrong one
// waits a second.
func (s *Service) confirm(ctx context.Context, account int64, current string) error {
	checking.Lock()
	hash, err := s.db.PasswordHash(ctx, account)
	wrong := err == nil && (hash == "" || bcrypt.CompareHashAndPassword([]byte(hash), []byte(current)) != nil)
	checking.Unlock()
	if err != nil {
		return err
	}
	if wrong {
		sleep(ctx, WrongPasswordDelay)
		return ErrWrongPassword
	}
	return nil
}

// ChangeUsername renames the username an account signs in with, given its current password.
func (s *Service) ChangeUsername(ctx context.Context, account int64, current, username string) error {
	if err := s.confirm(ctx, account, current); err != nil {
		return err
	}
	name, err := Username(username)
	if err != nil {
		return err
	}
	return s.db.RenameSignIn(ctx, account, PasswordIdentity(name), name)
}

// ChangePassword replaces an account's own password, given its current one, and revokes every
// other session of the account, returning each revoked session's public ID and token hash.
func (s *Service) ChangePassword(ctx context.Context, account int64, keep, current, next string) (map[string]string, error) {
	if err := s.confirm(ctx, account, current); err != nil {
		return nil, err
	}
	hash, err := Hash(next)
	if err != nil {
		return nil, err
	}
	if err := s.db.SetPassword(ctx, account, account, hash); err != nil {
		return nil, err
	}
	return s.db.RevokeOtherSessions(ctx, account, keep)
}
