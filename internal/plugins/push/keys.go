package push

import (
	"crypto/ecdh"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	webpush "github.com/SherClockHolmes/webpush-go"
)

type keys struct {
	Private string `json:"private"`
	Public  string `json:"public"`
}

func readKeys(path string) (keys, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return keys{}, err
	}
	var pair keys
	if json.Unmarshal(data, &pair) != nil {
		return keys{}, fmt.Errorf("invalid Studio VAPID keys")
	}
	private, err := base64.RawURLEncoding.DecodeString(pair.Private)
	if err != nil || len(private) > 32 {
		return keys{}, fmt.Errorf("invalid Studio VAPID private key")
	}
	padded := make([]byte, 32)
	copy(padded[32-len(private):], private)
	key, err := ecdh.P256().NewPrivateKey(padded)
	public, publicErr := base64.RawURLEncoding.DecodeString(pair.Public)
	if err != nil || publicErr != nil || !slices.Equal(key.PublicKey().Bytes(), public) {
		return keys{}, fmt.Errorf("invalid Studio VAPID key pair")
	}
	return pair, nil
}

func loadKeys(dir string) (keys, error) {
	path := filepath.Join(dir, "studio-vapid.json")
	pair, err := readKeys(path)
	if err == nil || !errors.Is(err, os.ErrNotExist) {
		return pair, err
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return keys{}, err
	}
	tmp, err := os.CreateTemp(dir, ".studio-vapid-")
	if err != nil {
		return keys{}, err
	}
	defer os.Remove(tmp.Name())
	if err = json.NewEncoder(tmp).Encode(keys{Private: private, Public: public}); err != nil {
		tmp.Close()
		return keys{}, err
	}
	if err = tmp.Sync(); err != nil {
		tmp.Close()
		return keys{}, err
	}
	if err = tmp.Close(); err != nil {
		return keys{}, err
	}
	if err = os.Link(tmp.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
		return keys{}, err
	}
	return readKeys(path)
}
