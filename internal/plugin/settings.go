package plugin

import (
	"bytes"
	"errors"
	"fmt"
	"os"

	"gopkg.in/yaml.v3"
)

func Settings(values map[string]any, target any) error {
	raw, err := yaml.Marshal(values)
	if err != nil {
		return errors.New("invalid plugin settings")
	}
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(target); err != nil {
		return errors.New("invalid plugin settings")
	}
	return nil
}

func Env(field, name string) (string, error) {
	if name == "" {
		return "", fmt.Errorf("%s is required", field)
	}
	if value := os.Getenv(name); value != "" {
		return value, nil
	}
	return "", fmt.Errorf("%s is required", name)
}
