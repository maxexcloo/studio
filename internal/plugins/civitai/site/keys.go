package site

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

// CommentKey is the key Civitai's comments are read with: the account's own where it has
// connected one, else Studio's. Civitai answers no comments without one.
func (s *Service) CommentKey(ctx context.Context, account int64) (string, error) {
	if s.Connected != nil {
		if key, err := s.Connected(ctx, account); err != nil || key != "" {
			return key, err
		}
	}
	return s.key, nil
}

// Sealer encrypts stored API keys with a key Studio keeps in its data directory.
func (s *Service) Sealer() (cipher.AEAD, error) {
	s.sealerMu.Lock()
	defer s.sealerMu.Unlock()
	if s.sealerAEAD != nil {
		return s.sealerAEAD, nil
	}
	path := filepath.Join(s.DataDir, "studio-civitai.key")
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key, err = newSealKey(s.DataDir, path)
	}
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("invalid Studio Civitai key file")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	s.sealerAEAD = aead
	return aead, nil
}

// newSealKey writes a key file whole, and reads back whichever a request made first.
func newSealKey(dir, path string) ([]byte, error) {
	tmp, err := os.CreateTemp(dir, ".studio-civitai-")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	key := make([]byte, 32)
	rand.Read(key)
	_, err = tmp.Write(key)
	if err = errors.Join(err, tmp.Sync(), tmp.Close()); err != nil {
		return nil, err
	}
	if err = os.Link(tmp.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	return os.ReadFile(path)
}
