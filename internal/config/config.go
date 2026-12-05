package config

import (
	"fmt"
	"os"

	"gopkg.in/yaml.v3"
)

type Config struct {
	Listen    string            `yaml:"listen"`
	PublicURL string            `yaml:"public-url"`
	DataDir   string            `yaml:"data-dir"`
	Auth      Auth              `yaml:"auth"`
	Radiance  Radiance          `yaml:"radiance"`
	Push      Push              `yaml:"push"`
	Plugins   map[string]Plugin `yaml:"plugins"`
}

type Plugin struct {
	Enabled  bool           `yaml:"enabled"`
	Settings map[string]any `yaml:",inline"`
}

type Auth struct {
	Mode            string `yaml:"mode"`
	AdminSubject    string `yaml:"admin-subject"`
	Issuer          string `yaml:"issuer"`
	ClientID        string `yaml:"client-id"`
	ClientSecretEnv string `yaml:"client-secret-env"`
	ClientSecret    string `yaml:"-"`
}

type Radiance struct {
	URL       string `yaml:"url"`
	APIKeyEnv string `yaml:"api-key-env"`
	APIKey    string `yaml:"-"`
}

type Push struct {
	APNS *APNS `yaml:"apns"`
}

type APNS struct {
	TeamID      string `yaml:"team-id"`
	KeyID       string `yaml:"key-id"`
	Topic       string `yaml:"topic"`
	Environment string `yaml:"environment"`
	KeyEnv      string `yaml:"key-env"`
	Key         string `yaml:"-"`
}

func read() (Config, error) {
	var c Config
	path, err := secret("STUDIO_CONFIG")
	if err != nil {
		return c, err
	}
	file, err := os.Open(path)
	if err != nil {
		return c, fmt.Errorf("STUDIO_CONFIG: %w", err)
	}
	defer file.Close()
	decoder := yaml.NewDecoder(file)
	decoder.KnownFields(true)
	if err := decoder.Decode(&c); err != nil {
		// YAML type errors can include values from the file.
		return c, fmt.Errorf("STUDIO_CONFIG: expected a Studio YAML configuration matching config/studio.example.yaml")
	}
	return c, nil
}

func DataDirectory() (string, error) {
	c, err := read()
	if err == nil && c.DataDir == "" {
		err = fmt.Errorf("data-dir is required")
	}
	return c.DataDir, err
}

func Load() (Config, error) {
	c, err := read()
	if err != nil {
		return c, err
	}
	type field struct{ name, value string }
	fields := []field{
		{"listen", c.Listen}, {"public-url", c.PublicURL}, {"data-dir", c.DataDir},
		{"radiance.url", c.Radiance.URL}, {"radiance.api-key-env", c.Radiance.APIKeyEnv},
	}
	switch c.Auth.Mode {
	case "single-user":
	case "oidc":
		fields = append(fields, field{"auth.issuer", c.Auth.Issuer},
			field{"auth.client-id", c.Auth.ClientID},
			field{"auth.client-secret-env", c.Auth.ClientSecretEnv})
	default:
		return c, fmt.Errorf("auth.mode: expected single-user or oidc")
	}
	if apns := c.Push.APNS; apns != nil {
		if apns.Environment != "sandbox" && apns.Environment != "production" {
			return c, fmt.Errorf("push.apns.environment: expected sandbox or production")
		}
		fields = append(fields, field{"push.apns.team-id", apns.TeamID}, field{"push.apns.key-id", apns.KeyID},
			field{"push.apns.topic", apns.Topic},
			field{"push.apns.key-env", apns.KeyEnv})
	}
	for _, field := range fields {
		if field.value == "" {
			return c, fmt.Errorf("%s is required", field.name)
		}
	}
	c.Radiance.APIKey, err = secret(c.Radiance.APIKeyEnv)
	if err != nil {
		return c, err
	}
	if c.Auth.Mode == "oidc" {
		c.Auth.ClientSecret, err = secret(c.Auth.ClientSecretEnv)
	}
	if apns := c.Push.APNS; err == nil && apns != nil {
		apns.Key, err = secret(apns.KeyEnv)
	}
	return c, err
}

func secret(name string) (string, error) {
	value := os.Getenv(name)
	if value == "" {
		return "", fmt.Errorf("%s is required", name)
	}
	return value, nil
}
