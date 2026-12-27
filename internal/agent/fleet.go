package agent

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"

	"go.yaml.in/yaml/v4"
)

// FleetModel is one entry under models: in Radiance's fleet file. Model, Pool and TP are fixed
// once an entry exists: a model's file changes through the files API, and its cards and the rest
// of the file need a person who knows the hardware. Every other field is one PUT may set; a field
// it leaves out is removed.
type FleetModel struct {
	Name     string                    `json:"name" yaml:"-"`
	Model    string                    `json:"model,omitempty" yaml:"model"`
	Pool     []string                  `json:"pool,omitempty" yaml:"pool"`
	TP       int                       `json:"tp,omitempty" yaml:"tp"`
	Aliases  []string                  `json:"aliases,omitempty" yaml:"aliases"`
	Priority *int                      `json:"priority,omitempty" yaml:"priority"`
	Pin      *bool                     `json:"pin,omitempty" yaml:"pin"`
	LoRADir  *string                   `json:"loraDir,omitempty" yaml:"lora-dir"`
	MaxLoRAs *int                      `json:"maxLoras,omitempty" yaml:"max-loras"`
	Variants map[string]map[string]any `json:"variants,omitempty" yaml:"variants"`
	// Metadata is Studio's own facts about the model, which Radiance shows on its card.
	Metadata map[string]any `json:"metadata,omitempty" yaml:"metadata"`
}

type pair struct {
	key   string
	value any
}

// editable lists the keys a PUT sets, with the value it gives each, nil to remove it.
func (m FleetModel) editable() []pair {
	or := func(value any, set bool) any {
		if !set {
			return nil
		}
		return value
	}
	return []pair{
		{"aliases", or(m.Aliases, len(m.Aliases) > 0)},
		{"lora-dir", deref(m.LoRADir)},
		{"max-loras", deref(m.MaxLoRAs)},
		{"metadata", or(m.Metadata, len(m.Metadata) > 0)},
		{"pin", deref(m.Pin)},
		{"priority", deref(m.Priority)},
		{"variants", or(m.Variants, len(m.Variants) > 0)},
	}
}

func deref[T any](p *T) any {
	if p == nil {
		return nil
	}
	return *p
}

// Fleet is the fleet file's model entries and the version a change must name in If-Match.
type Fleet struct {
	Version string       `json:"version"`
	Models  []FleetModel `json:"models"`
}

// FleetConfig is the full text of Radiance's fleet file and the version a change must name in If-Match.
type FleetConfig struct {
	Version string `json:"version"`
	Text    string `json:"text"`
}

// Preview is the fleet file a change would write.
type Preview struct {
	Text string `json:"text"`
}

var modelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

type fleet struct {
	mu   sync.Mutex
	root *os.Root
	name string
	// models are the models folders, one of which a new entry's file must be in.
	models []folder
}

func openFleet(file string, models []folder) (*fleet, error) {
	root, err := os.OpenRoot(filepath.Dir(file))
	if err != nil {
		return nil, err
	}
	f := &fleet{root: root, name: filepath.Base(file), models: models}
	if _, err := f.read(); err != nil {
		return nil, err
	}
	return f, nil
}

func version(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (f *fleet) read() ([]byte, error) { return f.root.ReadFile(f.name) }

// parseMapping checks that raw is a valid YAML document whose top level is a mapping.
func parseMapping(raw []byte) error {
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return errors.New("the fleet file isn't valid YAML")
	}
	if len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return errors.New("the fleet file isn't a YAML mapping")
	}
	return nil
}

// parse reads the file's document and its models mapping.
func parse(raw []byte) (*yaml.Node, *yaml.Node, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, nil, errors.New("the fleet file isn't valid YAML")
	}
	if len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return nil, nil, errors.New("the fleet file isn't a YAML mapping")
	}
	top := doc.Content[0]
	if models := value(top, "models"); models != nil && models.Kind == yaml.MappingNode {
		return &doc, models, nil
	}
	return nil, nil, errors.New("the fleet file has no models mapping")
}

// value is a mapping's value for key, or nil.
func value(mapping *yaml.Node, key string) *yaml.Node {
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value == key {
			return mapping.Content[i+1]
		}
	}
	return nil
}

func entries(models *yaml.Node) ([]FleetModel, error) {
	out := []FleetModel{}
	for i := 0; i+1 < len(models.Content); i += 2 {
		var m FleetModel
		if err := models.Content[i+1].Decode(&m); err != nil {
			return nil, errors.New("the fleet entry " + models.Content[i].Value + " can't be read")
		}
		m.Name = models.Content[i].Value
		out = append(out, m)
	}
	return out, nil
}

func encode(doc *yaml.Node) ([]byte, error) {
	plainMerges(doc)
	var b bytes.Buffer
	encoder := yaml.NewEncoder(&b)
	encoder.SetIndent(2)
	if err := encoder.Encode(doc); err != nil {
		return nil, err
	}
	return b.Bytes(), encoder.Close()
}

// plainMerges drops the !!merge tag the YAML encoder would write on << keys, which Radiance's parser and
// people write without.
func plainMerges(n *yaml.Node) {
	if n.Kind == yaml.ScalarNode && n.Value == "<<" && n.Tag == "!!merge" {
		n.Tag = ""
	}
	for _, c := range n.Content {
		plainMerges(c)
	}
}

// set gives key value in mapping, keeping the key's comments, and the old value as written when
// it is equal or else its flow style; a nil value removes the key. A new key goes in name order
// when sorted, else last.
func set(mapping *yaml.Node, key string, v any, sorted bool) error {
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value != key {
			continue
		}
		if v == nil {
			mapping.Content = append(mapping.Content[:i], mapping.Content[i+2:]...)
			return nil
		}
		var n yaml.Node
		if err := n.Encode(v); err != nil {
			return err
		}
		old := mapping.Content[i+1]
		var was, now any
		if old.Decode(&was) == nil && n.Decode(&now) == nil && reflect.DeepEqual(was, now) {
			return nil
		}
		if old.Style&yaml.FlowStyle != 0 {
			flow(&n)
		}
		n.LineComment, n.HeadComment, n.FootComment = old.LineComment, old.HeadComment, old.FootComment
		mapping.Content[i+1] = &n
		return nil
	}
	if v == nil {
		return nil
	}
	n, ok := v.(*yaml.Node)
	if !ok {
		n = &yaml.Node{}
		if err := n.Encode(v); err != nil {
			return err
		}
	}
	k := &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}
	at := len(mapping.Content)
	for i := 0; sorted && i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value > key {
			at = i
			break
		}
	}
	mapping.Content = append(mapping.Content[:at], append([]*yaml.Node{k, n}, mapping.Content[at:]...)...)
	return nil
}

func flow(n *yaml.Node) {
	if n.Kind == yaml.MappingNode || n.Kind == yaml.SequenceNode {
		n.Style |= yaml.FlowStyle
	}
}

// write keeps the current text as name.previous, then swaps the new text in and reads it back, as
// a host's memory can flip bits on the way to disk.
func (f *fleet) write(current, next []byte) error {
	if replaceFile(f.root, f.name+".previous", current) != nil || replaceFile(f.root, f.name, next) != nil {
		return errors.New("could not write the fleet file")
	}
	if back, err := f.read(); err != nil || !bytes.Equal(back, next) {
		_ = replaceFile(f.root, f.name, current)
		return errors.New("the fleet file read back differently, so it was put back")
	}
	return nil
}

func (s *Server) fleetFile(w http.ResponseWriter) *fleet {
	if s.fleet == nil {
		problem(w, http.StatusNotFound, "This agent has no fleet file")
	}
	return s.fleet
}

func (s *Server) getFleet(w http.ResponseWriter, _ *http.Request) {
	f := s.fleetFile(w)
	if f == nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the fleet file")
		return
	}
	_, models, err := parse(raw)
	if err != nil {
		problem(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	list, err := entries(models)
	if err != nil {
		problem(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	reply(w, http.StatusOK, Fleet{Version: version(raw), Models: list})
}

func (s *Server) getFleetConfig(w http.ResponseWriter, _ *http.Request) {
	f := s.fleetFile(w)
	if f == nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the fleet file")
		return
	}
	reply(w, http.StatusOK, FleetConfig{Version: version(raw), Text: string(raw)})
}

func (s *Server) putFleetConfig(w http.ResponseWriter, r *http.Request) {
	f := s.fleetFile(w)
	if f == nil {
		return
	}
	var body struct {
		Text      string `json:"text"`
		CheckOnly bool   `json:"checkOnly,omitempty"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || !errors.Is(decoder.Decode(new(any)), io.EOF) {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the fleet file")
		return
	}
	match := strings.Trim(r.Header.Get("If-Match"), `"`)
	switch {
	case match == "":
		problem(w, http.StatusPreconditionRequired, "Name the fleet file's version in If-Match")
		return
	case match != version(raw):
		problem(w, http.StatusPreconditionFailed, "The fleet file changed; reload it and try again")
		return
	}
	next := []byte(body.Text)
	if err := parseMapping(next); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.CheckOnly {
		reply(w, http.StatusOK, FleetConfig{Version: version(raw), Text: body.Text})
		return
	}
	if err := f.write(raw, next); err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	reply(w, http.StatusOK, FleetConfig{Version: version(next), Text: body.Text})
}

// change applies edit to the fleet file at the version If-Match names and writes it; with
// ?preview=1 it answers the text it would write instead, for Radiance to check first.
func (s *Server) change(w http.ResponseWriter, r *http.Request, edit func(models *yaml.Node, current []byte) (int, error)) {
	f := s.fleetFile(w)
	if f == nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the fleet file")
		return
	}
	match := strings.Trim(r.Header.Get("If-Match"), `"`)
	switch {
	case match == "":
		problem(w, http.StatusPreconditionRequired, "Name the fleet file's version in If-Match")
		return
	case match != version(raw):
		problem(w, http.StatusPreconditionFailed, "The fleet file changed; reload it and try again")
		return
	}
	doc, models, err := parse(raw)
	if err != nil {
		problem(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if status, err := edit(models, raw); err != nil {
		problem(w, status, err.Error())
		return
	}
	next, err := encode(doc)
	if err == nil && r.URL.Query().Get("preview") == "1" {
		reply(w, http.StatusOK, Preview{Text: string(next)})
		return
	}
	if err == nil {
		err = f.write(raw, next)
	}
	if err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	list, _ := entries(models)
	reply(w, http.StatusOK, Fleet{Version: version(next), Models: list})
}

func (s *Server) putFleetModel(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var m FleetModel
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&m) != nil {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	if !modelID.MatchString(name) {
		problem(w, http.StatusBadRequest, "Model IDs use letters, digits and ._-")
		return
	}
	s.change(w, r, func(models *yaml.Node, _ []byte) (int, error) {
		entry := value(models, name)
		if entry != nil {
			var current FleetModel
			if entry.Kind != yaml.MappingNode || entry.Decode(&current) != nil {
				return http.StatusUnprocessableEntity, errors.New("the fleet entry can't be read")
			}
			if m.Model != "" && m.Model != current.Model || m.TP != 0 && m.TP != current.TP || len(m.Pool) > 0 && !slices.Equal(m.Pool, current.Pool) {
				return http.StatusBadRequest, errors.New("an entry's model, tp and pool stay as they are")
			}
		} else {
			if len(m.Pool) > 0 || m.Model == "" {
				return http.StatusBadRequest, errors.New("a new entry names its model file")
			}
			if err := s.fleet.modelFile(m.Model); err != nil {
				return http.StatusBadRequest, err
			}
			if m.TP < 0 || m.TP > 64 {
				return http.StatusBadRequest, errors.New("tp is the number of cards")
			}
			entry = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
			_ = set(models, name, entry, true)
			_ = set(entry, "model", m.Model, false)
			if m.TP > 0 {
				_ = set(entry, "tp", m.TP, false)
			}
		}
		for _, e := range m.editable() {
			if err := set(entry, e.key, e.value, false); err != nil {
				return http.StatusBadRequest, err
			}
		}
		return 0, nil
	})
}

// modelFile checks a new entry's model path is a file or folder in one of the models folders.
func (f *fleet) modelFile(model string) error {
	inside := false
	var paths []string
	for _, dir := range f.models {
		paths = append(paths, dir.path)
		rel, err := filepath.Rel(dir.path, filepath.Clean(model))
		if err != nil || !filepath.IsAbs(model) || !filepath.IsLocal(rel) {
			continue
		}
		inside = true
		if _, err := dir.root.Stat(rel); err == nil {
			return nil
		}
	}
	if !inside {
		return errors.New("a new entry's model is in " + strings.Join(paths, " or "))
	}
	return errors.New("the model file doesn't exist")
}

// eachModel visits every value of models that names a model file, an entry's own or a variant's.
func eachModel(models *yaml.Node, visit func(model *yaml.Node)) {
	model := func(entry *yaml.Node) {
		if m := value(entry, "model"); m != nil && m.Kind == yaml.ScalarNode {
			visit(m)
		}
	}
	for i := 1; i < len(models.Content); i += 2 {
		model(models.Content[i])
		if variants := value(models.Content[i], "variants"); variants != nil && variants.Kind == yaml.MappingNode {
			for j := 1; j < len(variants.Content); j += 2 {
				model(variants.Content[j])
			}
		}
	}
}

// rename names a renamed model file's new path in every entry whose model named the old one, by its
// path or, as Radiance may see the folder elsewhere, by its path under the folder. A file of the
// same name in another models folder is left alone.
func (f *fleet) rename(dir, name, to string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		return err
	}
	doc, models, err := parse(raw)
	if err != nil {
		return err
	}
	moved := false
	eachModel(models, func(model *yaml.Node) {
		if model.Value == filepath.Join(dir, name) || strings.HasSuffix(model.Value, "/"+name) && !f.inAnother(dir, name, model.Value) {
			model.Value = strings.TrimSuffix(model.Value, name) + to
			moved = true
		}
	})
	if !moved {
		return nil
	}
	next, err := encode(doc)
	if err != nil {
		return err
	}
	return f.write(raw, next)
}

// inAnother reports whether model is the path of name in a models folder other than dir.
func (f *fleet) inAnother(dir, name, model string) bool {
	return slices.ContainsFunc(f.models, func(other folder) bool {
		return other.path != dir && other.file(name) == filepath.Clean(model)
	})
}

// paths reads the paths the fleet file names model files by.
func (f *fleet) paths() ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		return nil, err
	}
	_, models, err := parse(raw)
	if err != nil {
		return nil, err
	}
	var paths []string
	eachModel(models, func(model *yaml.Node) { paths = append(paths, filepath.Clean(model.Value)) })
	return paths, nil
}

func (s *Server) deleteFleetModel(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	s.change(w, r, func(models *yaml.Node, _ []byte) (int, error) {
		if value(models, name) == nil {
			return http.StatusNotFound, errors.New("the fleet has no such model")
		}
		return 0, set(models, name, nil, true)
	})
}

// restoreFleet swaps the previous text back in, as Studio does when Radiance refuses an edit.
func (s *Server) restoreFleet(w http.ResponseWriter, r *http.Request) {
	f := s.fleetFile(w)
	if f == nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, err := f.read()
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the fleet file")
		return
	}
	match := strings.Trim(r.Header.Get("If-Match"), `"`)
	switch {
	case match == "":
		problem(w, http.StatusPreconditionRequired, "Name the fleet file's version in If-Match")
		return
	case match != version(raw):
		problem(w, http.StatusPreconditionFailed, "The fleet file changed; reload it and try again")
		return
	}
	previous, err := f.root.ReadFile(f.name + ".previous")
	if errors.Is(err, fs.ErrNotExist) {
		problem(w, http.StatusNotFound, "There is no previous fleet file")
		return
	} else if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the previous fleet file")
		return
	}
	if err := f.write(raw, previous); err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	reply(w, http.StatusOK, map[string]string{"version": version(previous)})
}
