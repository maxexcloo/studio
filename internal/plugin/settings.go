package plugin

import "os"

// EnvError is a key a setting ending -env doesn't give: Name is the unset variable, the one it
// names or its own (config.Variable).
type EnvError struct{ Field, Name string }

func (e *EnvError) Error() string {
	return e.Field + ": the environment variable " + e.Name + " is not set"
}

func Env(field, name string) (string, error) {
	if name == "" {
		return "", &EnvError{Field: field}
	}
	if value := os.Getenv(name); value != "" {
		return value, nil
	}
	return "", &EnvError{Field: field, Name: name}
}
