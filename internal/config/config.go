// Package config is Studio's settings. Each is defined once, on its struct field here or in a
// plugin's settings type; config/studio.example.yaml is generated from them
// (go test ./cmd/studio -run Example -update).
//
// Studio starts with defaults when no studio.yaml is given, while a file that is given still fails
// on missing required keys. A turned-on plugin whose key's environment variable is unset is off for
// that run instead (plugin.Waiting), and --check still reports it.
//
// Every setting Studio doesn't need to start is app:"true". The file alone keeps where data lives,
// the server's address, sign-in, commands Studio runs, nested blocks and maps (Cloud's gateways,
// adapter paths) and the variables naming keys. Numbers few ever change, retries, pauses and each
// background task's own hours, are app:"saved" (Setting.Saved): only the file and the environment set
// them, and what the app saved before that applies until either does.
//
// Precedence is STUDIO_<KEY> environment variables, then studio.yaml, then SQLite, then defaults.
// Edits in Administration write back to a writable studio.yaml, preserving its comments, while
// environment variables and a read-only file's keys stay locked. Secrets are named by environment
// variable only, never written to YAML or exported.
package config

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.yaml.in/yaml/v4"

	"github.com/maxexcloo/studio/internal/safety"
)

// Config is Studio's configuration. Every field documents itself in tags (settings.go): doc, an
// optional default or example, and app:"true" where administrators may also set it in the app.
type Config struct {
	Server     Server            `yaml:"server" doc:"Where Studio listens and the address people reach it at."`
	DataDir    string            `yaml:"data-dir" doc:"The folder holding Studio's database and media, relative to where Studio starts (/ in the image, so /data)." default:"data"`
	Auth       Auth              `yaml:"auth" doc:"How people sign in."`
	Radiance   Radiance          `yaml:"radiance" doc:"The Radiance server that runs local models."`
	Agent      *Agent            `yaml:"agent" doc:"Studio Agent, which manages Radiance's model and LoRA files and its fleet file for administrators: url and api-key-env reach one beside Radiance (Kubernetes, compose); model-dir and lora-dir have Studio run it itself on Radiance's computer. Unset, Studio offers none of this."`
	Models     Models            `yaml:"models" doc:"Studio's model for each role, Administration › Models; each is optional, and a person's own under Settings › Models goes first. Embedding also takes one of the Cloud plugin's, which sends thumbnails, prompts and captions off this server."`
	Generation Generation        `yaml:"generation" doc:"How Studio treats generations that fail."`
	Gallery    Gallery           `yaml:"gallery" doc:"How the gallery keeps results nobody rates."`
	Background Background        `yaml:"background" doc:"Paces and switches background AI work (gallery captions, titles and embeddings, Taste vectors, and Dream reviews and proposals), which yields to people and runs only while its model is resident or a card has room for it; inside its hours each task goes before Dream and may load its model in place of idle ones."`
	Benchmarks Benchmarks        `yaml:"benchmarks" doc:"The benchmark tools administrators run on Radiance's text models from Administration › Performance; optional. Studio offers each one it finds installed where it runs or answering as a sidecar, and its image holds none."`
	Library    Library           `yaml:"library" doc:"Library, Studio's records of models, LoRAs, templates and guides."`
	Safety     Safety            `yaml:"safety" doc:"The check that refuses sexual work plainly naming someone under 18; nothing turns it off."`
	Updates    Updates           `yaml:"updates" doc:"How standalone binaries check for and install new releases; ignored in containers."`
	Plugins    map[string]Plugin `yaml:"plugins" doc:"The compiled-in plugins; Chat, Compare, Dream, Push, Shares and Taste run unless turned off, the rest once enabled."`
}

type Server struct {
	Host      string `yaml:"host" doc:"Interface Studio listens on; 0.0.0.0 listens on all interfaces." default:"127.0.0.1"`
	Port      int    `yaml:"port" min:"1" max:"65535" doc:"TCP port Studio listens on." default:"8787"`
	PublicURL string `yaml:"public-url" doc:"Public address for browsers, sign-in and links." example:"https://studio.example.org"`
}

func (s Server) Address() string { return net.JoinHostPort(s.Host, strconv.Itoa(s.Port)) }

type Auth struct {
	Mode            string `yaml:"mode" options:"values:single-user,local,oidc" doc:"How people sign in: this computer, passwords or single sign-on." default:"single-user"`
	AdminGroup      string `yaml:"admin-group" doc:"Single sign-on group granted administrator access first." example:"administrators"`
	AdminSubject    string `yaml:"admin-subject" doc:"Single sign-on subject granted administrator access first." example:"subject-id"`
	Issuer          string `yaml:"issuer" doc:"Single sign-on identity provider address." example:"https://login.example.org"`
	ClientID        string `yaml:"client-id" doc:"Single sign-on client ID for Studio." example:"studio"`
	ClientSecretEnv string `yaml:"client-secret-env" doc:"Environment variable holding the single sign-on secret." example:"STUDIO_AUTH_CLIENT_SECRET"`
	PasswordSignIn  bool   `yaml:"password-sign-in" doc:"Allows administrator password sign-in while single sign-on is on." default:"false"`
	ClientSecret    string `yaml:"-"`
}

type Radiance struct {
	URL           string `yaml:"url" doc:"Where Studio reaches Radiance." default:"http://localhost:8000" app:"true"`
	APIKeyEnv     string `yaml:"api-key-env" doc:"Environment variable holding Radiance's API key." example:"STUDIO_RADIANCE_API_KEY"`
	APIKey        string `yaml:"-"`
	TextURL       string `yaml:"text-url" doc:"Optional separate OpenAI-compatible server for local text and embeddings." example:"http://localhost:8001" app:"true"`
	TextAPIKeyEnv string `yaml:"text-api-key-env" doc:"Environment variable holding the local text server's API key." example:"STUDIO_RADIANCE_TEXT_API_KEY"`
	TextAPIKey    string `yaml:"-"`
	// GPUUse is how Studio shares Radiance's cards: GPUAutomatic, GPUSideBySide or GPUFullSpeed.
	GPUUse string `yaml:"gpu-use" options:"values:automatic,side-by-side,full-speed" doc:"Automatic keeps to one card beside text." default:"automatic" app:"true" live:"true"`
}

// The ways Studio shares Radiance's cards, radiance.gpu-use's values.
const (
	GPUAutomatic  = "automatic"
	GPUSideBySide = "side-by-side"
	GPUFullSpeed  = "full-speed"
)

type Agent struct {
	URL                           string   `yaml:"url" doc:"Where Studio reaches Studio Agent, running beside Radiance." example:"http://localhost:8790" app:"true"`
	APIKeyEnv                     string   `yaml:"api-key-env" doc:"Environment variable holding the shared Studio Agent key." example:"STUDIO_AGENT_API_KEY"`
	ModelDir                      string   `yaml:"model-dir" doc:"Radiance models folder for the built-in Studio Agent." example:"/models" app:"true"`
	ExtraModelDirs                []string `yaml:"extra-model-dirs" doc:"More Radiance models folders for the built-in Studio Agent, on other disks." example:"[/models-fast]" app:"true"`
	LoRADir                       string   `yaml:"lora-dir" doc:"Radiance LoRAs folder for the built-in Studio Agent." example:"/models/loras" app:"true"`
	RadianceConfig                string   `yaml:"radiance-config" doc:"Radiance fleet file for the built-in Studio Agent." example:"/models/radiance.yaml" app:"true"`
	HFTokenEnv                    string   `yaml:"hf-token-env" doc:"Environment variable holding a Hugging Face download token." example:"STUDIO_AGENT_HF_TOKEN"`
	CivitaiTokenEnv               string   `yaml:"civitai-token-env" doc:"Environment variable holding a Civitai download token." example:"STUDIO_AGENT_CIVITAI_TOKEN"`
	APIKey, HFToken, CivitaiToken string   `yaml:"-"`
}

// Models are Studio's model for each role, in models.Roles's order, which it converts to.
type Models struct {
	ImageFast      string `yaml:"image-fast" options:"models:image+cloud" unset:"models.image-quality,Best Ready Image Model" doc:"Makes images and drafts unless Quality is picked." example:"image-model" app:"true" live:"true"`
	ImageQuality   string `yaml:"image-quality" options:"models:image+cloud" unset:"models.image-fast,Best Ready Image Model" doc:"Makes images when Quality is picked." example:"quality-image-model" app:"true" live:"true"`
	VideoFast      string `yaml:"video-fast" options:"models:video+cloud" unset:"models.video-quality,Best Ready Video Model" doc:"Makes videos unless Quality is picked." example:"video-model" app:"true" live:"true"`
	VideoQuality   string `yaml:"video-quality" options:"models:video+cloud" unset:"models.video-fast,Best Ready Video Model" doc:"Makes videos when Quality is picked." example:"quality-video-model" app:"true" live:"true"`
	Text           string `yaml:"text" options:"models:chat+cloud" unset:"Any Ready Text Model" doc:"Starts chats and writes prompts; a model or shared preset." example:"cloud/text-model" app:"true" live:"true"`
	BackgroundText string `yaml:"background-text" options:"models:chat+cloud" unset:"models.text,Any Ready Text Model" doc:"Writes suggestions, titles and Dream's prompts." example:"text-chat" app:"true" live:"true"`
	Vision         string `yaml:"vision" options:"models:vision" unset:"Any Ready Vision Model" doc:"Reads images; captions and reviews need one chosen." example:"vision-chat" app:"true" live:"true"`
	Embedding      string `yaml:"embedding" options:"models:embedding+cloud" doc:"Runs Similar and Taste." example:"embedding-model" app:"true"`
	Mask           string `yaml:"mask" options:"models:mask" unset:"First Listed" doc:"Selects a picture's subject for Paint Mask." example:"mask-model" app:"true" live:"true"`
}

type Generation struct {
	RetryAttempts int `yaml:"retry-attempts" min:"0" max:"10" doc:"Retries on the same model before switching." default:"1" app:"saved"`
	RetryDelay    int `yaml:"retry-delay-seconds" min:"1" max:"3600" doc:"Seconds before the first retry; doubles with each." default:"30" app:"saved"`
	UpscaleRuns   int `yaml:"upscale-runs" min:"1" max:"16" doc:"How many run at once." default:"1" app:"true"`
	AudioRuns     int `yaml:"audio-runs" min:"1" max:"16" doc:"How many run at once." default:"1" app:"true"`
	CloudRuns     int `yaml:"cloud-runs" min:"1" max:"32" needs:"cloud" doc:"Images and videos each." default:"4" app:"true"`
	PauseAfter    int `yaml:"pause-after-failures" min:"0" max:"100" doc:"Failures in a row before a model pauses; 0 never." default:"5" app:"saved"`
	PauseMinutes  int `yaml:"pause-minutes" min:"1" max:"1440" doc:"Minutes before a paused model runs again." default:"30" app:"saved"`
}

type Gallery struct {
	ArchiveUnratedDays int `yaml:"archive-unrated-days" min:"0" max:"3650" doc:"Unused results; 0 never." default:"0" app:"true"`
}

type Background struct {
	Window       string `yaml:"window" options:"hours" doc:"When Upkeep goes before Dream." default:"01:00-07:00" app:"true"`
	Timezone     string `yaml:"timezone" options:"timezone" unset:"The Server's" hint:"-" doc:"The time zone of Upkeep's and Dream's hours; unset, the server's." example:"UTC" app:"true"`
	IdleMinutes  int    `yaml:"idle-minutes" min:"0" doc:"Also runs when idle; 0 never." default:"15" app:"true"`
	MaxPerMinute int    `yaml:"max-per-minute" min:"1" max:"600" doc:"Background requests." default:"12" app:"true"`
	// Each switch below turns one background task on or off.
	Captions       bool `yaml:"captions" doc:"Titles and tags media with the vision model." default:"true" app:"true"`
	Titles         bool `yaml:"titles" doc:"Titles new results from prompts until captioned." default:"true" app:"true"`
	Embeddings     bool `yaml:"embeddings" doc:"Makes gallery media findable by Similar." default:"true" app:"true"`
	DreamReviews   bool `yaml:"dream-reviews" needs:"dream" doc:"Reviews Dream results and checks its images." default:"true" app:"true"`
	DreamProposals bool `yaml:"dream-proposals" needs:"dream" doc:"Suggests Dream projects." default:"true" app:"true"`
	// Each task below keeps hours of its own, or the window's while unset.
	CaptionsWindow     string `yaml:"captions-window" options:"hours" doc:"When captions run; unset, Upkeep's hours." example:"01:00-07:00" app:"saved"`
	EmbeddingsWindow   string `yaml:"embeddings-window" options:"hours" doc:"When embeddings go before Dream; unset, Upkeep's hours." example:"01:00-07:00" app:"saved"`
	DreamReviewsWindow string `yaml:"dream-reviews-window" options:"hours" doc:"When Dream reviews run; unset, Upkeep's hours." example:"01:00-07:00" app:"saved"`
	// From and To are the window's times after midnight in Location.
	From, To time.Duration  `yaml:"-"`
	Location *time.Location `yaml:"-"`
}

type Benchmarks struct {
	BetterBench    string `yaml:"betterbench" doc:"BetterBench command or sidecar URL." default:"betterbench"`
	MicroBenchmark string `yaml:"microbenchmark" doc:"microBenchmark command or sidecar URL." default:"microbenchmark"`
	QualityBench   string `yaml:"qualitybench" doc:"QualityBench command or sidecar URL." default:"qualitybench"`
}

type Library struct {
	AdapterPaths map[string]string `yaml:"adapter-paths" doc:"LoRA files by adapter ID, for adapters Radiance doesn't list; optional." example:"{example-adapter: /models/loras/example.safetensors}"`
}

type Safety struct {
	WordsFile string `yaml:"words-file" doc:"File changing the words Studio refuses, relative to studio.yaml." example:"safety.yaml"`
}

type Updates struct {
	Mode string `yaml:"mode" options:"values:off,check,auto" doc:"Whether standalone binaries check for or install new releases automatically." default:"check" app:"true" live:"true"`
}

// The ways standalone binaries handle new releases, updates.mode's values.
const (
	UpdatesOff   = "off"
	UpdatesCheck = "check"
	UpdatesAuto  = "auto"
)

type Plugin struct {
	Enabled  bool           `yaml:"enabled" doc:"Run this plugin." default:"false" app:"true"`
	Settings map[string]any `yaml:",inline"`
}

// File is studio.yaml as read, before the settings stored in the app fill what it leaves out.
type File struct {
	state *fileState
}

type fileState struct {
	mu   sync.RWMutex
	path string
	tree map[string]any
}

// Read parses studio.yaml, an empty File without a path; Resolve checks it against Config.
func Read(path string) (File, error) {
	s := &fileState{path: path, tree: map[string]any{}}
	f := File{state: s}
	if path == "" {
		return f, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return f, fmt.Errorf("--config: %w", err)
	}
	if err := yaml.Unmarshal(raw, &s.tree); err != nil {
		return f, fmt.Errorf("--config: %w", err)
	}
	if s.tree == nil {
		s.tree = map[string]any{}
	}
	return f, nil
}

func (f File) snapshot() map[string]any {
	if f.state == nil {
		return map[string]any{}
	}
	f.state.mu.RLock()
	defer f.state.mu.RUnlock()
	return cloneValue(f.state.tree).(map[string]any)
}

// WithSetting returns a copy of f with key set to value (or removed when value is nil) in memory,
// without touching disk, for validating a candidate edit before writing it.
func (f File) WithSetting(key string, value any) File {
	tree := f.snapshot()
	if value == nil {
		removeKey(tree, key)
	} else {
		assign(tree, key, value)
	}
	for _, was := range replaced(key) {
		removeKey(tree, was)
	}
	return File{state: &fileState{path: f.Path(), tree: tree}}
}

// EditableSettings returns the settings administrators can edit in-app for this File:
// every scalar/list setting (except data-dir and the app:"saved" ones) when studio.yaml is writable
// or no config file is used, or only app:"true" settings when running against a read-only studio.yaml.
func (f File) EditableSettings(settings []Setting) []Setting {
	if f.Writable() || f.Path() == "" {
		return slices.DeleteFunc(slices.Clone(settings), func(s Setting) bool {
			return !s.Editable() || s.Saved || s.Key == "data-dir"
		})
	}
	return AppSettings(settings)
}

// Has reports whether the file sets key, a Setting's dotted path.
func (f File) Has(key string) bool {
	if f.state == nil {
		return false
	}
	f.state.mu.RLock()
	defer f.state.mu.RUnlock()
	_, ok := lookup(f.state.tree, key)
	return ok
}

// Values is each setting's value and where it comes from, in precedence order:
// environment variable (STUDIO_<KEY>), config file (studio.yaml), in-app stored values (SQLite),
// or the setting's default (which for -env keys is Variable while that secret variable is set).
// Settings set nowhere are left out.
func (f File) Values(settings []Setting, stored map[string]json.RawMessage) map[string]Value {
	values, _ := f.values(settings, stored)
	return values
}

func (f File) values(settings []Setting, stored map[string]json.RawMessage) (map[string]Value, error) {
	tree := f.snapshot()
	noFile := f.Path() == ""
	values := map[string]Value{}
	var firstErr error
	// An old key fills its role as a value set in the app would, so the app can change it.
	older := func(key string) bool {
		text, _ := values["models.text"].Value.(string)
		model := oldModel(tree, key, text)
		if model != "" {
			values[key] = Value{model, "app"}
		}
		return model != ""
	}
	for _, s := range settings {
		if v, ok, err := parseEnv(s); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		} else if ok {
			values[s.Key] = Value{v, "env"}
			continue
		}
		allowStored := s.App || s.Saved || (noFile && s.Editable() && s.Key != "data-dir")
		if v, ok := lookup(tree, s.Key); ok {
			values[s.Key] = Value{v, "file"}
		} else if raw, ok := stored[s.Key]; ok && allowStored {
			var v any
			if json.Unmarshal(raw, &v) == nil {
				values[s.Key] = Value{v, "app"}
			}
		} else if older(s.Key) {
			continue
		} else if s.Default != nil {
			values[s.Key] = Value{s.Default, "default"}
		} else if strings.HasSuffix(s.Key, "-env") && os.Getenv(Variable(s.Key)) != "" {
			values[s.Key] = Value{Variable(s.Key), "default"}
		}
	}
	// A plugin on by default stays off without the plugins it needs; one turned on is refused instead.
	for _, s := range settings {
		if values[s.Key].Source == "default" && slices.ContainsFunc(s.Requires, func(id string) bool {
			return values["plugins."+id+".enabled"].Value != true
		}) {
			values[s.Key] = Value{false, "default"}
		}
	}
	return values, firstErr
}

// Kept is each app setting the file sets whose stored value differs, as the JSON to store, so
// taking a setting out of the file leaves it as it was.
func (f File) Kept(settings []Setting, stored map[string]json.RawMessage) map[string]json.RawMessage {
	tree := f.snapshot()
	kept := map[string]json.RawMessage{}
	for _, s := range AppSettings(settings) {
		if v, ok := lookup(tree, s.Key); ok {
			if raw, err := json.Marshal(v); err == nil && !bytes.Equal(raw, stored[s.Key]) {
				kept[s.Key] = raw
			}
		}
	}
	return kept
}

// Saved is the app:"saved" settings that hold a value from the app: those it still sets, and those the
// environment or the file sets now, whose value from the app has no more use.
func (f File) Saved(settings []Setting, stored map[string]json.RawMessage) (applying, done []string) {
	values := f.Values(settings, stored)
	for _, s := range settings {
		if _, ok := stored[s.Key]; !ok || !s.Saved {
			continue
		}
		if values[s.Key].Source == "app" {
			applying = append(applying, s.Key)
		} else {
			done = append(done, s.Key)
		}
	}
	return applying, done
}

// Value is a setting's value and its source: env, file, app or default.
type Value struct {
	Value  any    `json:"value"`
	Source string `json:"source"`
}

// Resolve is the configuration that environment variables, the file, stored app settings and
// defaults make together (in that precedence order), with each required secret read from its
// environment variable.
func (f File) Resolve(settings []Setting, stored map[string]json.RawMessage) (Config, error) {
	return f.resolve(settings, stored, "")
}

// ResolveEdit validates a candidate configuration while editing key in-app, deferring cross-field
// completeness errors for multi-field blocks (such as agent.model-dir + agent.lora-dir, or single
// sign-on) so one half can be saved before the other, and other settings meanwhile, while still
// checking conflicts, bounds and types. Resolve checks the rest before Studio restarts.
func (f File) ResolveEdit(settings []Setting, stored map[string]json.RawMessage, key string) (Config, error) {
	return f.resolve(settings, stored, key)
}

func (f File) resolve(settings []Setting, stored map[string]json.RawMessage, editingKey string) (Config, error) {
	var c Config
	tree := f.snapshot()
	values, err := f.values(settings, stored)
	if err != nil {
		return c, err
	}
	dropRetired(tree)
	for key, v := range values {
		if v.Source != "file" && !strings.HasSuffix(key, "-env") {
			assign(tree, key, v.Value)
		}
	}
	// A variable alone doesn't turn on an optional block, such as agent.
	for key, v := range values {
		if v.Source == "file" || !strings.HasSuffix(key, "-env") {
			continue
		}
		if (v.Source == "env" || v.Source == "app") && !isOptionalBlock(key) {
			assign(tree, key, v.Value)
			continue
		}
		block, _ := lookup(tree, key[:strings.LastIndex(key, ".")])
		if _, used := block.(map[string]any); used {
			assign(tree, key, v.Value)
		}
	}
	if err := Decode(tree, &c); err != nil {
		return c, err
	}
	if err := checkBounds(settings, tree); err != nil {
		return c, err
	}
	// Beside studio.yaml, wherever Studio starts.
	if words := c.Safety.WordsFile; words != "" && f.Path() != "" && !filepath.IsAbs(words) {
		c.Safety.WordsFile = filepath.Join(filepath.Dir(f.Path()), words)
	}
	return c, c.validate(editingKey)
}

func isOptionalBlock(key string) bool {
	return strings.HasPrefix(key, "agent.") ||
		strings.HasPrefix(key, "plugins.cloud.chat.") ||
		strings.HasPrefix(key, "plugins.cloud.grok-usage.")
}

// checkBounds enforces min and max tags on every numeric setting present in tree.
func checkBounds(settings []Setting, tree map[string]any) error {
	for _, s := range settings {
		if s.Min == nil && s.Max == nil {
			continue
		}
		raw, ok := lookup(tree, s.Key)
		if !ok || raw == nil {
			continue
		}
		n, ok := asInt(raw)
		if !ok {
			if _, large := raw.(uint64); large {
				return fmt.Errorf("%s: out of range", s.Key)
			}
			continue
		}
		if s.Min != nil && n < *s.Min {
			return fmt.Errorf("%s: expected at least %d", s.Key, *s.Min)
		}
		if s.Max != nil && n > *s.Max {
			return fmt.Errorf("%s: expected at most %d", s.Key, *s.Max)
		}
	}
	return nil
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

func removeKey(tree map[string]any, key string) {
	parts := strings.Split(key, ".")
	removeParts(tree, parts)
}

func removeParts(tree map[string]any, parts []string) {
	if len(parts) == 1 {
		delete(tree, parts[0])
		return
	}
	next, ok := tree[parts[0]].(map[string]any)
	if !ok {
		return
	}
	removeParts(next, parts[1:])
	if len(next) == 0 {
		delete(tree, parts[0])
	}
}

func (c *Config) validate(editingKey string) error {
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return fmt.Errorf("server.port: expected a TCP port")
	}
	if c.Server.PublicURL == "" {
		c.Server.PublicURL = "http://localhost:" + strconv.Itoa(c.Server.Port)
	}
	if _, err := safety.Read(c.Safety.WordsFile); err != nil {
		return fmt.Errorf("safety.words-file: %w", err)
	}
	type field struct{ name, value string }
	fields := []field{{"server.host", c.Server.Host}, {"data-dir", c.DataDir}, {"radiance.url", c.Radiance.URL}}
	switch c.Auth.Mode {
	case "single-user", "local":
	case "oidc":
		if editingKey == "" {
			fields = append(fields, field{"auth.issuer", c.Auth.Issuer},
				field{"auth.client-id", c.Auth.ClientID})
		}
	default:
		return fmt.Errorf("auth.mode: expected single-user, local or oidc")
	}
	if err := c.Background.parse(); err != nil {
		return err
	}
	if !slices.Contains([]string{GPUAutomatic, GPUSideBySide, GPUFullSpeed}, c.Radiance.GPUUse) {
		return fmt.Errorf("radiance.gpu-use: expected automatic, side-by-side or full-speed")
	}
	if !slices.Contains([]string{UpdatesOff, UpdatesCheck, UpdatesAuto}, c.Updates.Mode) {
		return fmt.Errorf("updates.mode: expected off, check or auto")
	}
	if a := c.Agent; a != nil {
		localAgent := a.ModelDir != "" || len(a.ExtraModelDirs) > 0 || a.LoRADir != "" || a.RadianceConfig != ""
		switch {
		case a.URL != "" && localAgent:
			return fmt.Errorf("agent: set url or model-dir, not both")
		case localAgent:
			if editingKey == "" {
				if a.ModelDir == "" {
					fields = append(fields, field{"agent.model-dir", a.ModelDir})
				}
				if a.LoRADir == "" {
					fields = append(fields, field{"agent.lora-dir", a.LoRADir})
				}
			}
		case editingKey == "":
			fields = append(fields, field{"agent.url", a.URL})
		}
	}
	for _, field := range fields {
		if field.value == "" {
			return fmt.Errorf("%s is required", field.name)
		}
	}
	var err error
	if c.Radiance.APIKeyEnv != "" && editingKey != "radiance.api-key-env" {
		c.Radiance.APIKey, err = secret("radiance.api-key-env", c.Radiance.APIKeyEnv)
	}
	if err == nil && c.Radiance.TextAPIKeyEnv != "" && editingKey != "radiance.text-api-key-env" {
		c.Radiance.TextAPIKey, err = secret("radiance.text-api-key-env", c.Radiance.TextAPIKeyEnv)
	}
	if err == nil && c.Auth.Mode == "oidc" && editingKey == "" {
		c.Auth.ClientSecret, err = secret("auth.client-secret-env", c.Auth.ClientSecretEnv)
	}
	if a := c.Agent; err == nil && a != nil {
		if a.URL != "" && editingKey == "" {
			a.APIKey, err = secret("agent.api-key-env", a.APIKeyEnv)
		}
		if err == nil && a.HFTokenEnv != "" && editingKey != "agent.hf-token-env" {
			a.HFToken, err = secret("agent.hf-token-env", a.HFTokenEnv)
		}
		if err == nil && a.CivitaiTokenEnv != "" && editingKey != "agent.civitai-token-env" {
			a.CivitaiToken, err = secret("agent.civitai-token-env", a.CivitaiTokenEnv)
		}
	}
	return err
}

func (b *Background) parse() error {
	if b.IdleMinutes < 0 {
		return fmt.Errorf("background.idle-minutes: expected zero or a positive number")
	}
	if b.MaxPerMinute <= 0 {
		return fmt.Errorf("background.max-per-minute: expected a positive number")
	}
	b.Location = time.Local
	if b.Timezone != "" {
		var err error
		if b.Location, err = time.LoadLocation(b.Timezone); err != nil {
			return fmt.Errorf("background.timezone: expected a time zone such as UTC")
		}
	}
	var err error
	if b.From, b.To, err = Hours("background.window", b.Window); err != nil {
		return err
	}
	for key, window := range map[string]string{"captions": b.CaptionsWindow, "dream-reviews": b.DreamReviewsWindow, "embeddings": b.EmbeddingsWindow} {
		if _, _, err := Hours("background."+key+"-window", window); err != nil {
			return err
		}
	}
	return nil
}

// Hours reads the daily span of the setting key, such as 01:00-07:00, as times after midnight. An
// empty span, or one that ends as it starts, is any hour.
func Hours(key, span string) (from, to time.Duration, err error) {
	if span == "" {
		return 0, 0, nil
	}
	first, last, ok := strings.Cut(span, "-")
	start, fromErr := time.Parse("15:04", strings.TrimSpace(first))
	end, toErr := time.Parse("15:04", strings.TrimSpace(last))
	if !ok || fromErr != nil || toErr != nil {
		return 0, 0, fmt.Errorf("%s: expected a daily span such as 01:00-07:00", key)
	}
	if start.Equal(end) {
		return 0, 0, nil
	}
	after := func(t time.Time) time.Duration {
		return time.Duration(t.Hour())*time.Hour + time.Duration(t.Minute())*time.Minute
	}
	return after(start), after(end), nil
}

// secret reads the environment variable that the setting key names, or its Variable.
func secret(key, name string) (string, error) {
	name = cmp.Or(name, Variable(key))
	value := os.Getenv(name)
	if value == "" {
		return "", fmt.Errorf("%s: the environment variable %s is not set", key, name)
	}
	return value, nil
}

// Decode decodes tree into target strictly. A failure names the first key that is unknown or of
// the wrong type, without its value.
func Decode(tree map[string]any, target any) error {
	if decode(tree, target) == nil {
		return nil
	}
	return fmt.Errorf("%s: not a setting here, or the wrong type", failing(tree, nil, reflect.TypeOf(target).Elem()))
}

func decode(tree map[string]any, target any) error {
	raw, err := yaml.Marshal(tree)
	if err != nil {
		return err
	}
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(target); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}

// failing is the dotted key below path whose value alone fails to decode into t.
func failing(tree map[string]any, path []string, t reflect.Type) string {
	for _, key := range slices.Sorted(maps.Keys(tree)) {
		at := append(slices.Clone(path), key)
		single := any(tree[key])
		for _, a := range slices.Backward(at) {
			single = map[string]any{a: single}
		}
		if decode(single.(map[string]any), reflect.New(t).Interface()) == nil {
			continue
		}
		if inner, ok := tree[key].(map[string]any); ok {
			if deeper := failing(inner, at, t); deeper != "" {
				return deeper
			}
		}
		return strings.Join(at, ".")
	}
	return strings.Join(path, ".")
}
