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

// Local sign-in's failures; a wrong username or password is one error, so neither is revealed.
var (
	ErrWrongPassword = errors.New("That username and password don't match")
	ErrShortPassword = fmt.Errorf("Choose a password of at least %d characters", minPassword)
	ErrUsername      = errors.New("Choose a username of letters, digits, dots, dashes or underscores")
)

// checking runs password checks one at a time, so guesses can't run in parallel.
var checking sync.Mutex

// Hash is a password's bcrypt hash, refusing one too short.
func Hash(password string) (string, error) {
	if len([]rune(password)) < minPassword {
		return "", ErrShortPassword
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(hash), err
}

// Username checks a local username, which signs in in any case.
func Username(name string) (string, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" || len(name) > 64 || strings.ContainsFunc(name, func(r rune) bool {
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

// SetUp makes local sign-in's first administrator and signs them in.
func (s *Service) SetUp(w http.ResponseWriter, r *http.Request, username, password string) error {
	if s.mode != "local" {
		return store.ErrSetUp
	}
	name, err := Username(username)
	if err != nil {
		return err
	}
	hash, err := Hash(password)
	if err != nil {
		return err
	}
	account, err := s.db.SetUp(r.Context(), s.Identity(name), name, hash)
	if err == nil {
		_, err = s.start(w, r, account)
	}
	return err
}

// SignInWithPassword signs a local account in. A wrong username or password waits a second.
func (s *Service) SignInWithPassword(w http.ResponseWriter, r *http.Request, username, password string) error {
	if s.mode != "local" {
		return ErrWrongPassword
	}
	checking.Lock()
	name, _ := Username(username)
	account, hash, err := s.db.PasswordAccount(r.Context(), s.Identity(name))
	if err == nil && (hash == "" || bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil) {
		err = ErrWrongPassword
	}
	checking.Unlock()
	if errors.Is(err, ErrWrongPassword) || errors.Is(err, sql.ErrNoRows) {
		time.Sleep(time.Second)
		return ErrWrongPassword
	}
	if err == nil {
		_, err = s.start(w, r, account)
	}
	return err
}

// ChangePassword replaces an account's own password, given its current one.
func (s *Service) ChangePassword(ctx context.Context, account int64, current, next string) error {
	hash, err := s.db.PasswordHash(ctx, account)
	if err != nil {
		return err
	}
	if hash == "" || bcrypt.CompareHashAndPassword([]byte(hash), []byte(current)) != nil {
		time.Sleep(time.Second)
		return ErrWrongPassword
	}
	if hash, err = Hash(next); err != nil {
		return err
	}
	return s.db.SetPassword(ctx, account, account, hash)
}
