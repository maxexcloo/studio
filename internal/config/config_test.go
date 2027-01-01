package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
)

type fixturePlugin struct {
	Model string   `yaml:"model" doc:"A model." example:"model" app:"true"`
	Hosts []string `yaml:"hosts" doc:"Allowed hosts." example:"[a.example.org]" app:"true"`
	Key   string   `yaml:"api-key-env" doc:"A key." example:"STUDIO_FIXTURE_API_KEY"`
}

func file(t *testing.T, yaml string) config.File {
	t.Helper()
	t.Setenv("RADIANCE_API_KEY", "fixture")
	path := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(path, []byte(`
server: { host: 127.0.0.1, port: 8787, public-url: "http://localhost:8787" }
data-dir: /data
radiance: { url: "http://radiance", api-key-env: RADIANCE_API_KEY }
`+yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSettingsListAppSettingsOnly(t *testing.T) {
	keys := map[string]config.Setting{}
	for _, s := range config.Settings(map[string]config.PluginType{"fixture": {Settings: &fixturePlugin{}}, "bare": {On: true}}) {
		keys[s.Key] = s
	}
	for _, key := range []string{"models.text", "gallery.archive-unrated-days", "plugins.bare.enabled", "plugins.fixture.enabled", "plugins.fixture.model", "radiance.url"} {
		if !keys[key].App {
			t.Errorf("%s isn't an app setting", key)
		}
	}
	// Listening, sign-in, data and secrets stay file-only.
	for _, key := range []string{"server.port", "data-dir", "auth.mode", "auth.admin-group", "radiance.api-key-env", "plugins.fixture.api-key-env"} {
		if s, ok := keys[key]; !ok || s.App {
			t.Errorf("%s: listed %v, app %v", key, ok, s.App)
		}
	}
	if s := keys["gallery.archive-unrated-days"]; s.Kind != "number" || s.Default != float64(0) {
		t.Errorf("archive-unrated-days: %+v", s)
	}
}

func TestFileWinsOverStoredSettings(t *testing.T) {
	f := file(t, `
models: { text: from-file }
plugins:
  fixture: { enabled: true, api-key-env: KEY }
`)
	settings := config.Settings(map[string]config.PluginType{"fixture": {Settings: &fixturePlugin{}}, "other": {}})
	stored := map[string]json.RawMessage{
		"models.text":             json.RawMessage(`"from-app"`),
		"models.vision":           json.RawMessage(`"vision"`),
		"plugins.fixture.enabled": json.RawMessage(`false`),
		"plugins.fixture.model":   json.RawMessage(`"model"`),
		"plugins.other.enabled":   json.RawMessage(`true`),
	}
	c, err := f.Resolve(settings, stored)
	if err != nil {
		t.Fatal(err)
	}
	if c.Models.Text != "from-file" || c.Models.Vision != "vision" || c.Background.MaxPerMinute != 12 {
		t.Errorf("resolved %q, %q, %d", c.Models.Text, c.Models.Vision, c.Background.MaxPerMinute)
	}
	if p := c.Plugins["fixture"]; !p.Enabled || p.Settings["model"] != "model" || p.Settings["api-key-env"] != "KEY" {
		t.Errorf("fixture plugin %+v", p)
	}
	if !c.Plugins["other"].Enabled {
		t.Error("a stored setting enables a plugin the file leaves out")
	}
	values := f.Values(settings, stored)
	for key, source := range map[string]string{"models.text": "file", "models.vision": "app", "plugins.fixture.enabled": "file",
		"background.max-per-minute": "default"} {
		if values[key].Source != source {
			t.Errorf("%s from %q, want %s", key, values[key].Source, source)
		}
	}
	if _, ok := values["models.embedding"]; ok {
		t.Error("an unset setting has a value")
	}
	if !f.Has("plugins.fixture.enabled") || f.Has("plugins.fixture.model") {
		t.Error("Has misreads the file")
	}
}

func TestAPluginOnByDefaultFollowsTheOnesItNeeds(t *testing.T) {
	settings := config.Settings(map[string]config.PluginType{"base": {On: true}, "leaning": {On: true, Needs: []string{"base"}}})
	for _, c := range []struct {
		yaml string
		on   bool
	}{
		{"", true},
		{"plugins: { base: { enabled: false } }\n", false},
		// Turned on, it stays on for Studio to refuse.
		{"plugins: { base: { enabled: false }, leaning: { enabled: true } }\n", true},
	} {
		if got := file(t, c.yaml).Values(settings, nil)["plugins.leaning.enabled"].Value; got != c.on {
			t.Errorf("%q: on %v, want %v", c.yaml, got, c.on)
		}
	}
}

func TestNoFileRunsSingleUserOnThisComputer(t *testing.T) {
	f, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	c, err := f.Resolve(config.Settings(nil), nil)
	if err != nil {
		t.Fatal(err)
	}
	if c.Server.Address() != "127.0.0.1:8787" || c.Server.PublicURL != "http://localhost:8787" || c.Auth.Mode != "single-user" ||
		c.Radiance.URL != "http://localhost:8000" || c.Radiance.APIKey != "" || c.Background.MaxPerMinute != 12 {
		t.Errorf("defaults %+v", c)
	}
	if c.DataDir != "data" {
		t.Errorf("data-dir %s", c.DataDir)
	}
	stored := map[string]json.RawMessage{
		"radiance.url": json.RawMessage(`"http://radiance:8000"`),
		"server.port":  json.RawMessage(`9090`),
		"data-dir":     json.RawMessage(`"/elsewhere"`),
	}
	if c, err := f.Resolve(config.Settings(nil), stored); err != nil || c.Radiance.URL != "http://radiance:8000" || c.Server.Port != 9090 || c.DataDir != "data" {
		t.Errorf("stored settings: radiance %s, port %d, data-dir %s, err %v", c.Radiance.URL, c.Server.Port, c.DataDir, err)
	}
}

func TestWritableFilePreservesCommentsAndValidatesEnvNames(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	original := "# Top comment\nserver:\n  host: 127.0.0.1 # keep me\n  port: 8787\n"
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if f.Path() != path || !f.Writable() {
		t.Fatalf("Path=%q Writable=%v", f.Path(), f.Writable())
	}
	if err := f.WriteSetting("server.public-url", "https://studio.example.org"); err != nil {
		t.Fatal(err)
	}
	if err := f.WriteSetting("radiance.api-key-env", "sk-secret-value-not-env"); err == nil {
		t.Fatal("WriteSetting accepted a raw secret for an -env key")
	}
	if err := f.WriteSetting("radiance.api-key-env", "STUDIO_RADIANCE_API_KEY"); err != nil {
		t.Fatal(err)
	}
	if err := f.WriteSetting("agent.model-dir", "/models"); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, want := range []string{"# Top comment", "# keep me", "public-url: https://studio.example.org", "api-key-env: STUDIO_RADIANCE_API_KEY", "model-dir: /models"} {
		if !strings.Contains(text, want) {
			t.Errorf("written YAML missing %q:\n%s", want, text)
		}
	}
	// Removing the last key in a block prunes the empty block so agent.url isn't required.
	if err := f.WriteSetting("agent.model-dir", nil); err != nil {
		t.Fatal(err)
	}
	if f.Has("agent.model-dir") || f.Has("agent") {
		t.Error("removing agent.model-dir left agent block behind")
	}
	// Read-only file reports Writable() == false.
	if err := os.Chmod(path, 0o444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(path, 0o600) })
	if f.Writable() {
		t.Error("read-only studio.yaml reported Writable() == true")
	}
}

func TestResolveEditAllowsPartialAgentSetupWhileRejectingConflicts(t *testing.T) {
	t.Parallel()
	settings := config.Settings(nil)
	f, _ := config.Read("")
	half := map[string]json.RawMessage{"agent.model-dir": json.RawMessage(`"/models"`)}
	if _, err := f.Resolve(settings, half); err == nil || !strings.Contains(err.Error(), "agent.lora-dir is required") {
		t.Errorf("strict Resolve should require agent.lora-dir, got %v", err)
	}
	if _, err := f.ResolveEdit(settings, half, "agent.model-dir"); err != nil {
		t.Errorf("ResolveEdit rejected partial agent.model-dir: %v", err)
	}
	// Another setting saves meanwhile, as it does while single sign-on is half filled in.
	half["auth.mode"] = json.RawMessage(`"oidc"`)
	if _, err := f.ResolveEdit(settings, half, "models.vision"); err != nil {
		t.Errorf("ResolveEdit rejected another setting: %v", err)
	}
	conflict := map[string]json.RawMessage{
		"agent.url":       json.RawMessage(`"http://agent:8790"`),
		"agent.model-dir": json.RawMessage(`"/models"`),
	}
	if _, err := f.ResolveEdit(settings, conflict, "agent.model-dir"); err == nil || !strings.Contains(err.Error(), "not both") {
		t.Errorf("ResolveEdit allowed url + model-dir conflict: %v", err)
	}
}

func TestFileValuesStayWhenTakenOut(t *testing.T) {
	settings := config.Settings(nil)
	kept := file(t, "models: { vision: from-file }\n").Kept(settings, nil)
	if string(kept["models.vision"]) != `"from-file"` {
		t.Fatalf("kept %s", kept)
	}
	if again := file(t, "models: { vision: from-file }\n").Kept(settings, kept); len(again) != 0 {
		t.Errorf("kept again %s", again)
	}
	if c, err := file(t, "").Resolve(settings, kept); err != nil || c.Models.Vision != "from-file" {
		t.Errorf("after taking it out: %q, %v", c.Models.Vision, err)
	}
}

func TestSettingsThatLeftTheAppKeepWhatItSaved(t *testing.T) {
	settings := config.Settings(nil)
	left := []string{"background.captions-window", "background.dream-reviews-window", "background.embeddings-window",
		"generation.pause-after-failures", "generation.pause-minutes", "generation.retry-attempts", "generation.retry-delay-seconds"}
	stored := map[string]json.RawMessage{
		"background.captions-window": json.RawMessage(`"22:00-23:00"`),
		"generation.pause-minutes":   json.RawMessage(`90`),
		"generation.retry-attempts":  json.RawMessage(`4`),
		"generation.upscale-runs":    json.RawMessage(`2`),
	}
	none, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	readOnly := file(t, "gallery: { archive-unrated-days: 3 }\n")
	if err := os.Chmod(readOnly.Path(), 0o400); err != nil {
		t.Fatal(err)
	}
	for name, f := range map[string]config.File{"no file": none, "a writable file": file(t, ""), "a read-only file": readOnly} {
		for _, s := range f.EditableSettings(settings) {
			if slices.Contains(left, s.Key) {
				t.Errorf("%s: the app still sets %s", name, s.Key)
			}
		}
		c, err := f.Resolve(settings, stored)
		if err != nil {
			t.Fatal(err)
		}
		if c.Generation.RetryAttempts != 4 || c.Generation.PauseMinutes != 90 || c.Background.CaptionsWindow != "22:00-23:00" || c.Generation.RetryDelay != 30 {
			t.Errorf("%s: %+v, %+v", name, c.Generation, c.Background)
		}
		raw, err := f.ExportYAML(settings, stored)
		if err != nil {
			t.Fatal(err)
		}
		for _, line := range []string{"captions-window: 22:00-23:00", "pause-minutes: 90", "retry-attempts: 4"} {
			if !strings.Contains(string(raw), line) {
				t.Errorf("%s: the export lacks %s:\n%s", name, line, raw)
			}
		}
	}
	// The file and the environment take over from what the app saved, and neither is stored in its place.
	t.Setenv("STUDIO_GENERATION_PAUSE_MINUTES", "15")
	f := file(t, "generation: { retry-attempts: 2 }\n")
	if c, err := f.Resolve(settings, stored); err != nil || c.Generation.RetryAttempts != 2 || c.Generation.PauseMinutes != 15 {
		t.Errorf("%+v, %v", c.Generation, err)
	}
	if applying, done := f.Saved(settings, stored); !slices.Equal(applying, []string{"background.captions-window"}) ||
		!slices.Equal(done, []string{"generation.retry-attempts", "generation.pause-minutes"}) {
		t.Errorf("applying %v, done with %v", applying, done)
	}
	if kept := f.Kept(settings, nil); kept["generation.retry-attempts"] != nil {
		t.Errorf("kept %s", kept)
	}
}

func TestSignInModes(t *testing.T) {
	for _, mode := range []string{"single-user", "local"} {
		if c, err := file(t, "auth: { mode: "+mode+" }\n").Resolve(config.Settings(nil), nil); err != nil || c.Auth.Mode != mode {
			t.Errorf("%s: %q, %v", mode, c.Auth.Mode, err)
		}
	}
	if _, err := file(t, "auth: { mode: oidc }\n").Resolve(config.Settings(nil), nil); err == nil || err.Error() != "auth.issuer is required" {
		t.Errorf("oidc without its issuer: %v", err)
	}
	t.Setenv("STUDIO_OIDC_CLIENT_SECRET", "fixture")
	if c, err := file(t, "auth: { mode: oidc, admin-group: administrators, issuer: https://login.example.org, client-id: studio, client-secret-env: STUDIO_OIDC_CLIENT_SECRET }\n").Resolve(config.Settings(nil), nil); err != nil || c.Auth.AdminGroup != "administrators" {
		t.Errorf("oidc with admin-group: %q, %v", c.Auth.AdminGroup, err)
	}
	if _, err := file(t, "auth: { mode: password }\n").Resolve(config.Settings(nil), nil); err == nil {
		t.Error("an unknown mode loaded")
	}
}

func TestResolveStaysStrict(t *testing.T) {
	f := file(t, "background: { window: 01:00-07:00, timezone: Australia/Sydney, max-per-minte: 3 }\n")
	if _, err := f.Resolve(config.Settings(nil), nil); err == nil || err.Error() != "background.max-per-minte: not a setting here, or the wrong type" {
		t.Errorf("an unknown key: %v", err)
	}
	f = file(t, "models: { vision: [secret-value] }\n")
	if _, err := f.Resolve(config.Settings(nil), nil); err == nil || err.Error() != "models.vision: not a setting here, or the wrong type" {
		t.Errorf("a wrong type: %v", err)
	}
	f = file(t, "")
	stored := map[string]json.RawMessage{"gallery.archive-unrated-days": json.RawMessage(`"many"`)}
	if _, err := f.Resolve(config.Settings(nil), stored); err == nil {
		t.Error("a stored value of the wrong type loaded")
	}
	stored = map[string]json.RawMessage{"background.window": json.RawMessage(`"later"`)}
	if _, err := f.Resolve(config.Settings(nil), stored); err == nil {
		t.Error("an invalid stored window loaded")
	}
	stored = map[string]json.RawMessage{"background.captions-window": json.RawMessage(`"25:00-07:00"`)}
	if _, err := f.Resolve(config.Settings(nil), stored); err == nil {
		t.Error("invalid stored hours loaded")
	}
	stored = map[string]json.RawMessage{"background.window": json.RawMessage(`"00:00-00:00"`)}
	if c, err := f.Resolve(config.Settings(nil), stored); err != nil || c.Background.From != c.Background.To {
		t.Errorf("a window of the whole day: %v", err)
	}
}

func TestReadPreservesYAMLSyntaxLine(t *testing.T) {
	path := filepath.Join(t.TempDir(), "broken.yaml")
	if err := os.WriteFile(path, []byte("server:\n  port: [unclosed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := config.Read(path); err == nil || !strings.Contains(err.Error(), "line") {
		t.Fatalf("broken YAML error = %v, want line detail", err)
	}
}

// A key's own variable is enough by itself; one the file names wins and must be set.
func TestKeysComeFromTheirOwnVariables(t *testing.T) {
	settings := config.Settings(map[string]config.PluginType{"fixture": {Settings: &fixturePlugin{}}})
	resolve := func(yaml string) (config.Config, error) {
		path := filepath.Join(t.TempDir(), "studio.yaml")
		if err := os.WriteFile(path, []byte(yaml), 0o600); err != nil {
			t.Fatal(err)
		}
		f, err := config.Read(path)
		if err != nil {
			t.Fatal(err)
		}
		return f.Resolve(settings, nil)
	}
	c, err := resolve("")
	if err != nil || c.Radiance.APIKey != "" || c.Plugins["fixture"].Settings["api-key-env"] != nil {
		t.Errorf("without variables: %v, %+v", err, c.Plugins["fixture"])
	}
	for _, name := range []string{"STUDIO_RADIANCE_API_KEY", "STUDIO_FIXTURE_API_KEY", "STUDIO_AGENT_API_KEY", "STUDIO_AGENT_HF_TOKEN"} {
		t.Setenv(name, name+"-value")
	}
	c, err = resolve("")
	if err != nil || c.Radiance.APIKey != "STUDIO_RADIANCE_API_KEY-value" || c.Plugins["fixture"].Settings["api-key-env"] != "STUDIO_FIXTURE_API_KEY" {
		t.Errorf("with variables: %v, %+v", err, c.Plugins["fixture"])
	}
	if c.Agent != nil {
		t.Error("a variable alone turned on studio-agent")
	}
	if c, err = resolve("agent: { url: http://agent }"); err != nil || c.Agent.APIKey != "STUDIO_AGENT_API_KEY-value" {
		t.Errorf("agent: %v", err)
	}
	if _, err = resolve("radiance: { api-key-env: STUDIO_TEST_UNSET }"); err == nil || !strings.Contains(err.Error(), "STUDIO_TEST_UNSET is not set") {
		t.Errorf("a named variable that is unset: %v", err)
	}
	t.Setenv("STUDIO_AGENT_API_KEY", "")
	if _, err = resolve("agent: { url: http://agent }"); err == nil || !strings.Contains(err.Error(), "STUDIO_AGENT_API_KEY is not set") {
		t.Errorf("agent without its key: %v", err)
	}
}

func TestResolveEnforcesMinMaxBounds(t *testing.T) {
	settings := config.Settings(nil)
	for _, tc := range []struct {
		name, yaml, want string
	}{
		{"below min", "generation: { retry-delay-seconds: 0 }\n", "generation.retry-delay-seconds"},
		{"above max", "generation: { retry-attempts: 11 }\n", "generation.retry-attempts"},
		{"above max background", "background: { max-per-minute: 601 }\n", "background.max-per-minute"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := file(t, tc.yaml).Resolve(settings, nil); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Resolve(%q) = %v, want error naming %s", tc.yaml, err, tc.want)
			}
		})
	}
	if _, err := file(t, "generation: { retry-attempts: 0, retry-delay-seconds: 3600 }\n").Resolve(settings, nil); err != nil {
		t.Fatalf("in-bounds Resolve failed: %v", err)
	}
}

func TestPrecedenceEnvOverFileOverAppOverDefault(t *testing.T) {
	f := file(t, `
models: { text: from-file }
background: { captions: false }
plugins:
  fixture: { enabled: false, model: file-model, hosts: [file.example.org] }
`)
	settings := config.Settings(map[string]config.PluginType{"fixture": {Settings: &fixturePlugin{}}})
	stored := map[string]json.RawMessage{
		"models.text":           json.RawMessage(`"from-app"`),
		"models.vision":         json.RawMessage(`"app-vision"`),
		"plugins.fixture.model": json.RawMessage(`"app-model"`),
	}
	t.Setenv("STUDIO_SERVER_PORT", "9090")
	t.Setenv("STUDIO_MODELS_TEXT", "from-env")
	t.Setenv("STUDIO_BACKGROUND_CAPTIONS", "true")
	t.Setenv("STUDIO_PLUGINS_FIXTURE_ENABLED", "true")
	t.Setenv("STUDIO_PLUGINS_FIXTURE_HOSTS", " a.example.org , b.example.org , ")
	t.Setenv("STUDIO_RADIANCE_API_KEY_ENV", "CUSTOM_RADIANCE_KEY")
	t.Setenv("CUSTOM_RADIANCE_KEY", "custom-secret")

	if got := config.EnvVar("plugins.fixture.hosts"); got != "STUDIO_PLUGINS_FIXTURE_HOSTS" {
		t.Fatalf("EnvVar = %q, want STUDIO_PLUGINS_FIXTURE_HOSTS", got)
	}
	if !config.HasEnv("server.port") || config.HasEnv("models.vision") {
		t.Fatal("HasEnv did not reflect environment state")
	}

	c, err := f.Resolve(settings, stored)
	if err != nil {
		t.Fatal(err)
	}
	if c.Server.Port != 9090 {
		t.Errorf("server.port = %d, want 9090 (env > file)", c.Server.Port)
	}
	if c.Models.Text != "from-env" {
		t.Errorf("models.text = %q, want from-env (env > file > app)", c.Models.Text)
	}
	if !c.Background.Captions {
		t.Error("background.captions = false, want true (env > file)")
	}
	if c.Radiance.APIKeyEnv != "CUSTOM_RADIANCE_KEY" || c.Radiance.APIKey != "custom-secret" {
		t.Errorf("radiance key env=%q val=%q, want CUSTOM_RADIANCE_KEY / custom-secret", c.Radiance.APIKeyEnv, c.Radiance.APIKey)
	}
	if c.Models.Vision != "app-vision" {
		t.Errorf("models.vision = %q, want app-vision (app > default)", c.Models.Vision)
	}
	if c.Background.MaxPerMinute != 12 {
		t.Errorf("background.max-per-minute = %d, want 12 (default)", c.Background.MaxPerMinute)
	}
	p := c.Plugins["fixture"]
	if !p.Enabled {
		t.Error("plugins.fixture.enabled = false, want true (env > file)")
	}
	if p.Settings["model"] != "file-model" {
		t.Errorf("plugins.fixture.model = %v, want file-model (file > app)", p.Settings["model"])
	}
	hosts, _ := p.Settings["hosts"].([]any)
	if len(hosts) != 2 || hosts[0] != "a.example.org" || hosts[1] != "b.example.org" {
		t.Errorf("plugins.fixture.hosts = %#v, want [a.example.org b.example.org]", p.Settings["hosts"])
	}

	values := f.Values(settings, stored)
	for key, want := range map[string]string{
		"server.port":               "env",
		"models.text":               "env",
		"background.captions":       "env",
		"plugins.fixture.enabled":   "env",
		"plugins.fixture.hosts":     "env",
		"radiance.api-key-env":      "env",
		"plugins.fixture.model":     "file",
		"models.vision":             "app",
		"background.max-per-minute": "default",
	} {
		if got := values[key].Source; got != want {
			t.Errorf("%s source = %q, want %q", key, got, want)
		}
	}
}

func TestEnvVarParseErrors(t *testing.T) {
	settings := config.Settings(nil)
	for _, tc := range []struct {
		name, env, value, want string
	}{
		{"invalid int", "STUDIO_SERVER_PORT", "not-a-port", "STUDIO_SERVER_PORT: invalid integer"},
		{"int above max", "STUDIO_SERVER_PORT", "70000", "STUDIO_SERVER_PORT: expected at most 65535"},
		{"int below min", "STUDIO_GENERATION_RETRY_DELAY_SECONDS", "0", "STUDIO_GENERATION_RETRY_DELAY_SECONDS: expected at least 1"},
		{"invalid bool", "STUDIO_BACKGROUND_CAPTIONS", "maybe", "STUDIO_BACKGROUND_CAPTIONS: invalid boolean"},
		{"raw secret in -env", "STUDIO_RADIANCE_API_KEY_ENV", "sk-secret", "STUDIO_RADIANCE_API_KEY_ENV"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tc.env, tc.value)
			f, _ := config.Read("")
			if _, err := f.Resolve(settings, nil); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Resolve with %s=%q got %v, want error containing %q", tc.env, tc.value, err, tc.want)
			}
		})
	}
}

func TestZeroConfigSQLitePersistsStartupSettingsAndEnvDataDir(t *testing.T) {
	t.Setenv("STUDIO_DATA_DIR", "/custom/data")
	f, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	stored := map[string]json.RawMessage{
		"server.host":            json.RawMessage(`"0.0.0.0"`),
		"server.port":            json.RawMessage(`9191`),
		"auth.mode":              json.RawMessage(`"local"`),
		"benchmarks.betterbench": json.RawMessage(`"http://bench:9000"`),
		"data-dir":               json.RawMessage(`"/ignored"`),
	}
	c, err := f.Resolve(config.Settings(nil), stored)
	if err != nil {
		t.Fatal(err)
	}
	if c.Server.Host != "0.0.0.0" || c.Server.Port != 9191 || c.Auth.Mode != "local" ||
		c.Benchmarks.BetterBench != "http://bench:9000" || c.DataDir != "/custom/data" {
		t.Errorf("unexpected resolved config: %+v", c)
	}
}

// The words file is found beside studio.yaml, and one that can't be read fails as studio.yaml does.
func TestWordsFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte("safety: {words-file: words.yaml}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Resolve(config.Settings(nil), nil); err == nil {
		t.Fatal("a missing words file was accepted")
	}
	words := filepath.Join(dir, "words.yaml")
	if err := os.WriteFile(words, []byte("add: {sexual: [placeholder]}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if c, err := file.Resolve(config.Settings(nil), nil); err != nil || c.Safety.WordsFile != words {
		t.Fatalf("words file = %q, %v", c.Safety.WordsFile, err)
	}
}
