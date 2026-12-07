package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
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
	Background Background        `yaml:"background"`
	Shares     *Shares           `yaml:"shares"`
	Plugins    map[string]Plugin `yaml:"plugins"`

	AssistantModel         string `yaml:"assistant-model" app:"The chat model that writes next steps and outlines results: a Radiance chat model or a cloud/ model. Unset, any resident Radiance chat model writes them."`
	AssistantFallbackModel string `yaml:"assistant-fallback-model" app:"The Radiance chat model loaded for next steps a person asks for while the cloud assistant model is out and no chat model is resident."`
	AssistantVisionModel   string `yaml:"assistant-vision-model" app:"The chat model that reads images for Recreate with AI: a cloud/ model that takes images or a Radiance chat model."`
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
	Enabled  bool           `yaml:"enabled" app:"Run this plugin."`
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

// Downloader is the sidecar beside Radiance that fetches model and LoRA files; downloads are
// unavailable without it.
type Downloader struct {
	URL    string `yaml:"url"`
	KeyEnv string `yaml:"key-env"`
	Key    string `yaml:"-"`
}

// Gallery names the Radiance models that describe and embed media in the background; each is optional.
type Gallery struct {
	VisionModel    string `yaml:"vision-model" app:"The vision chat model that writes captions, titles and tags for search and filters."`
	EmbeddingModel string `yaml:"embedding-model" app:"The image embedding model that finds Similar items."`
}

// Background paces background AI work on Radiance: gallery captions and embeddings, Taste
// vectors and Dream reviews.
type Background struct {
	Window       string `yaml:"window" app:"The daily span of local time, such as 01:00-07:00, when captions and Dream reviews run; embeddings run whenever Radiance is idle."`
	Timezone     string `yaml:"timezone" app:"The time zone of the window, such as Australia/Sydney."`
	MaxPerMinute int    `yaml:"max-per-minute" app:"The most background requests a minute." default:"12"`
	// From and To are the window's times after midnight in Location.
	From, To time.Duration  `yaml:"-"`
	Location *time.Location `yaml:"-"`
}

// File is studio.yaml as read, before the settings stored in the app fill what it leaves out.
type File struct {
	tree map[string]any
}

// Read parses studio.yaml; Resolve checks it against Config.
func Read(path string) (File, error) {
	var f File
	if path == "" {
		return f, fmt.Errorf("--config is required")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return f, fmt.Errorf("--config: %w", err)
	}
	if err := yaml.Unmarshal(raw, &f.tree); err != nil {
		return f, errMismatch
	}
	if f.tree == nil {
		f.tree = map[string]any{}
	}
	return f, nil
}

// YAML type errors can include values from the file.
var errMismatch = errors.New("--config: expected a Studio YAML configuration matching config/studio.example.yaml")

// Has reports whether the file sets key, a Setting's dotted path.
func (f File) Has(key string) bool {
	_, ok := lookup(f.tree, key)
	return ok
}

// Values is each setting's value and where it comes from: the file, the app's stored values
// (JSON by key) or the setting's default. Settings set nowhere are left out.
func (f File) Values(settings []Setting, stored map[string]json.RawMessage) map[string]Value {
	values := map[string]Value{}
	for _, s := range settings {
		if v, ok := lookup(f.tree, s.Key); ok {
			values[s.Key] = Value{v, "file"}
		} else if raw, ok := stored[s.Key]; ok {
			var v any
			if json.Unmarshal(raw, &v) == nil {
				values[s.Key] = Value{v, "app"}
			}
		} else if s.Default != nil {
			values[s.Key] = Value{s.Default, "default"}
		}
	}
	return values
}

// Value is a setting's value and its source: file, app or default.
type Value struct {
	Value  any    `json:"value"`
	Source string `json:"source"`
}

// Resolve is the configuration the file and the stored app settings make together, the file
// winning, with each required secret read from its environment variable.
func (f File) Resolve(settings []Setting, stored map[string]json.RawMessage) (Config, error) {
	var c Config
	tree := clone(f.tree)
	for key, v := range f.Values(settings, stored) {
		if v.Source != "file" {
			assign(tree, key, v.Value)
		}
	}
	raw, err := yaml.Marshal(tree)
	if err != nil {
		return c, errMismatch
	}
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(&c); err != nil && !errors.Is(err, io.EOF) {
		return c, errMismatch
	}
	return c, c.validate()
}

func lookup(tree map[string]any, key string) (any, bool) {
	var v any = tree
	for part := range strings.SplitSeq(key, ".") {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, false
		}
		if v, ok = m[part]; !ok {
			return nil, false
		}
	}
	return v, true
}

func assign(tree map[string]any, key string, value any) {
	parts := strings.Split(key, ".")
	for _, part := range parts[:len(parts)-1] {
		next, ok := tree[part].(map[string]any)
		if !ok {
			next = map[string]any{}
			tree[part] = next
		}
		tree = next
	}
	tree[parts[len(parts)-1]] = value
}

func clone(tree map[string]any) map[string]any {
	out := make(map[string]any, len(tree))
	for k, v := range tree {
		if m, ok := v.(map[string]any); ok {
			v = clone(m)
		}
		out[k] = v
	}
	return out
}

func (c *Config) validate() error {
	type field struct{ name, value string }
	fields := []field{
		{"server.host", c.Server.Host}, {"server.public-url", c.Server.PublicURL}, {"data-dir", c.DataDir},
		{"radiance.url", c.Radiance.URL}, {"radiance.api-key-env", c.Radiance.APIKeyEnv},
	}
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return fmt.Errorf("server.port: expected a TCP port")
	}
	switch c.Auth.Mode {
	case "single-user":
	case "oidc":
		fields = append(fields, field{"auth.issuer", c.Auth.Issuer},
			field{"auth.client-id", c.Auth.ClientID},
			field{"auth.client-secret-env", c.Auth.ClientSecretEnv})
	default:
		return fmt.Errorf("auth.mode: expected single-user or oidc")
	}
	if c.Shares != nil {
		fields = append(fields, field{"shares.signing-key-env", c.Shares.SigningKeyEnv})
	}
	if err := c.Background.parse(); err != nil {
		return err
	}
	if d := c.Downloader; d != nil {
		fields = append(fields, field{"downloader.url", d.URL}, field{"downloader.key-env", d.KeyEnv})
	}
	for _, field := range fields {
		if field.value == "" {
			return fmt.Errorf("%s is required", field.name)
		}
	}
	var err error
	c.Radiance.APIKey, err = secret(c.Radiance.APIKeyEnv)
	if err != nil {
		return err
	}
	if c.Auth.Mode == "oidc" {
		c.Auth.ClientSecret, err = secret(c.Auth.ClientSecretEnv)
	}
	if d := c.Downloader; err == nil && d != nil {
		d.Key, err = secret(d.KeyEnv)
	}
	if err == nil && c.Shares != nil {
		c.Shares.SigningKey, err = secret(c.Shares.SigningKeyEnv)
		if err == nil && len(c.Shares.SigningKey) < 32 {
			err = fmt.Errorf("%s: expected at least 32 bytes", c.Shares.SigningKeyEnv)
		}
	}
	return err
}

func (b *Background) parse() error {
	if b.MaxPerMinute <= 0 {
		return fmt.Errorf("background.max-per-minute: expected a positive number")
	}
	if b.Window == "" {
		return nil
	}
	from, to, ok := strings.Cut(b.Window, "-")
	start, fromErr := time.Parse("15:04", strings.TrimSpace(from))
	end, toErr := time.Parse("15:04", strings.TrimSpace(to))
	if !ok || fromErr != nil || toErr != nil || start.Equal(end) {
		return fmt.Errorf("background.window: expected a daily span such as 01:00-07:00")
	}
	b.From, b.To = time.Duration(start.Hour())*time.Hour+time.Duration(start.Minute())*time.Minute,
		time.Duration(end.Hour())*time.Hour+time.Duration(end.Minute())*time.Minute
	var err error
	if b.Location, err = time.LoadLocation(b.Timezone); err != nil || b.Timezone == "" {
		return fmt.Errorf("background.timezone: expected a time zone such as Australia/Sydney with background.window")
	}
	return nil
}

func secret(name string) (string, error) {
	value := os.Getenv(name)
	if value == "" {
		return "", fmt.Errorf("%s is required", name)
	}
	return value, nil
}
