package config

import (
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

type Config struct {
	Server     Server            `yaml:"server"`
	DataDir    string            `yaml:"data-dir"`
	Auth       Auth              `yaml:"auth"`
	Radiance   Radiance          `yaml:"radiance"`
	Downloader *Downloader       `yaml:"downloader"`
	Gallery    Gallery           `yaml:"gallery"`
	Push       Push              `yaml:"push"`
	Legacy     *Legacy           `yaml:"legacy"`
	Shares     *Shares           `yaml:"shares"`
	Plugins    map[string]Plugin `yaml:"plugins"`
}

// Legacy names a read-only legacy Studio data directory to sync from until cutover.
type Legacy struct {
	Source   string        `yaml:"source"`
	Interval time.Duration `yaml:"interval"`
}

// Shares names the key that signs share links so their owners can list them again.
type Shares struct {
	SigningKeyEnv string `yaml:"signing-key-env"`
	SigningKey    string `yaml:"-"`
}

type Server struct {
	Host      string `yaml:"host"`
	Port      int    `yaml:"port"`
	PublicURL string `yaml:"public-url"`
}

func (s Server) Address() string { return net.JoinHostPort(s.Host, strconv.Itoa(s.Port)) }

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
	// NativeRedirectURIs enables native app sign-in for these exact redirect URIs.
	NativeRedirectURIs []string `yaml:"native-redirect-uris"`
}

type Radiance struct {
	URL       string `yaml:"url"`
	APIKeyEnv string `yaml:"api-key-env"`
	APIKey    string `yaml:"-"`
	// UpscaleTokenEnv names the worker token of the upscale sidecar served at Radiance's address;
	// upscaling is unavailable without it.
	UpscaleTokenEnv string `yaml:"upscale-token-env"`
	UpscaleToken    string `yaml:"-"`
}

// Downloader is the sidecar beside Radiance that fetches model and LoRA files; downloads are
// unavailable without it.
type Downloader struct {
	URL    string `yaml:"url"`
	KeyEnv string `yaml:"key-env"`
	Key    string `yaml:"-"`
}

// Gallery names the Radiance models that describe and embed media in the background; each is optional.
type Gallery struct {
	VisionModel    string `yaml:"vision-model"`
	EmbeddingModel string `yaml:"embedding-model"`
}

type Push struct {
	APNS *APNS `yaml:"apns"`
}

type APNS struct {
	TeamID string `yaml:"team-id"`
	KeyID  string `yaml:"key-id"`
	Topic  string `yaml:"topic"`
	KeyEnv string `yaml:"key-env"`
	Key    string `yaml:"-"`
}

func read(path string) (Config, error) {
	var c Config
	if path == "" {
		return c, fmt.Errorf("--config is required")
	}
	file, err := os.Open(path)
	if err != nil {
		return c, fmt.Errorf("--config: %w", err)
	}
	defer file.Close()
	decoder := yaml.NewDecoder(file)
	decoder.KnownFields(true)
	if err := decoder.Decode(&c); err != nil {
		// YAML type errors can include values from the file.
		return c, fmt.Errorf("--config: expected a Studio YAML configuration matching config/studio.example.yaml")
	}
	return c, nil
}

func DataDirectory(path string) (string, error) {
	c, err := read(path)
	if err == nil && c.DataDir == "" {
		err = fmt.Errorf("data-dir is required")
	}
	return c.DataDir, err
}

func Load(path string) (Config, error) {
	c, err := read(path)
	if err != nil {
		return c, err
	}
	type field struct{ name, value string }
	fields := []field{
		{"server.host", c.Server.Host}, {"server.public-url", c.Server.PublicURL}, {"data-dir", c.DataDir},
		{"radiance.url", c.Radiance.URL}, {"radiance.api-key-env", c.Radiance.APIKeyEnv},
	}
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return c, fmt.Errorf("server.port: expected a TCP port")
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
	for _, uri := range c.Auth.NativeRedirectURIs {
		if u, err := url.Parse(uri); err != nil || u.Scheme == "" || strings.Contains(uri, "#") {
			return c, fmt.Errorf("auth.native-redirect-uris: expected absolute URIs without a fragment")
		}
	}
	if apns := c.Push.APNS; apns != nil {
		fields = append(fields, field{"push.apns.team-id", apns.TeamID}, field{"push.apns.key-id", apns.KeyID},
			field{"push.apns.topic", apns.Topic},
			field{"push.apns.key-env", apns.KeyEnv})
	}
	if legacy := c.Legacy; legacy != nil {
		if legacy.Interval <= 0 {
			return c, fmt.Errorf("legacy.interval: expected a duration such as 15m")
		}
		fields = append(fields, field{"legacy.source", legacy.Source})
	}
	if c.Shares != nil {
		fields = append(fields, field{"shares.signing-key-env", c.Shares.SigningKeyEnv})
	}
	if d := c.Downloader; d != nil {
		fields = append(fields, field{"downloader.url", d.URL}, field{"downloader.key-env", d.KeyEnv})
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
	if c.Radiance.UpscaleTokenEnv != "" {
		c.Radiance.UpscaleToken, err = secret(c.Radiance.UpscaleTokenEnv)
	}
	if err == nil && c.Auth.Mode == "oidc" {
		c.Auth.ClientSecret, err = secret(c.Auth.ClientSecretEnv)
	}
	if d := c.Downloader; err == nil && d != nil {
		d.Key, err = secret(d.KeyEnv)
	}
	if apns := c.Push.APNS; err == nil && apns != nil {
		apns.Key, err = secret(apns.KeyEnv)
	}
	if err == nil && c.Shares != nil {
		c.Shares.SigningKey, err = secret(c.Shares.SigningKeyEnv)
		if err == nil && len(c.Shares.SigningKey) < 32 {
			err = fmt.Errorf("%s: expected at least 32 bytes", c.Shares.SigningKeyEnv)
		}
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
