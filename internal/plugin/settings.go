package plugin

import (
	"fmt"
	"os"
)

func Env(field, name string) (string, error) {
	if name == "" {
		return "", fmt.Errorf("%s is required", field)
	}
	if value := os.Getenv(name); value != "" {
		return value, nil
	}
	return "", fmt.Errorf("%s: the environment variable %s is not set", field, name)
}
