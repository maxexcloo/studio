package plugin

import (
	"fmt"
	"os"

	"github.com/maxexcloo/studio/internal/config"
)

// Settings decodes a plugin's settings strictly, naming a bad key.
func Settings(values map[string]any, target any) error {
	return config.Decode(values, target)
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
