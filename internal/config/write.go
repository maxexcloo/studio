package config

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"go.yaml.in/yaml/v4"
)

var envVarPattern = regexp.MustCompile(`^[A-Z_][A-Z0-9_]*$`)

// ValidEnvName reports whether name is a valid environment variable name (never a raw secret).
func ValidEnvName(name string) bool {
	return envVarPattern.MatchString(name)
}

// Path is the studio.yaml path passed to Read, or "" when Studio runs without a config file.
func (f File) Path() string {
	if f.state == nil {
		return ""
	}
	return f.state.path
}

// Writable reports whether Studio has a studio.yaml file on disk that it can write to.
// Read-only mounts (such as Kubernetes ConfigMaps) and read-only files return false.
func (f File) Writable() bool {
	path := f.Path()
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() || info.Mode().Perm()&0o222 == 0 {
		return false
	}
	handle, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		return false
	}
	_ = handle.Close()
	return true
}

// WriteSetting updates or removes a dotted key in studio.yaml while preserving comments and
// formatting, then updates the in-memory tree. Secret values are never written: keys ending in
// -env accept only valid environment variable names.
func (f *File) WriteSetting(key string, value any) error {
	if f.state == nil || f.state.path == "" {
		return errors.New("studio.yaml is not configured")
	}
	if strings.HasSuffix(key, "-env") && value != nil {
		name, ok := value.(string)
		if !ok || !ValidEnvName(name) {
			return fmt.Errorf("%s: provide an environment variable name such as %s", key, Variable(key))
		}
	}
	f.state.mu.Lock()
	defer f.state.mu.Unlock()
	path := f.state.path
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return err
	}
	root := ensureMapping(&doc)
	parts := strings.Split(key, ".")
	if value == nil {
		deleteNode(root, parts)
	} else {
		var encoded yaml.Node
		if err := encoded.Encode(value); err != nil {
			return err
		}
		setNode(root, parts, &encoded)
	}
	for _, was := range replaced(key) {
		deleteNode(root, strings.Split(was, "."))
	}
	var buf bytes.Buffer
	if len(root.Content) > 0 || doc.HeadComment != "" || doc.FootComment != "" || root.HeadComment != "" || root.FootComment != "" {
		enc := yaml.NewEncoder(&buf)
		enc.SetIndent(2)
		if err := enc.Encode(&doc); err != nil {
			return err
		}
		if err := enc.Close(); err != nil {
			return err
		}
	}
	out := buf.Bytes()
	if err := writeFileAtomic(path, out, info.Mode().Perm()); err != nil {
		return err
	}
	next := map[string]any{}
	if err := yaml.Unmarshal(out, &next); err != nil {
		return err
	}
	if next == nil {
		next = map[string]any{}
	}
	f.state.tree = next
	return nil
}

func ensureMapping(doc *yaml.Node) *yaml.Node {
	if doc.Kind == 0 || len(doc.Content) == 0 {
		m := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		doc.Kind = yaml.DocumentNode
		doc.Content = []*yaml.Node{m}
		return m
	}
	if doc.Content[0].Kind != yaml.MappingNode {
		m := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map", HeadComment: doc.Content[0].HeadComment, FootComment: doc.Content[0].FootComment}
		doc.Content[0] = m
		return m
	}
	return doc.Content[0]
}

func setNode(mapping *yaml.Node, parts []string, value *yaml.Node) {
	if mapping.Style == yaml.FlowStyle && len(parts) > 1 {
		mapping.Style = 0
	}
	name := parts[0]
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value == name {
			if len(parts) == 1 {
				// Preserve any inline comment on the existing value node.
				value.LineComment = mapping.Content[i+1].LineComment
				mapping.Content[i+1] = value
				return
			}
			child := mapping.Content[i+1]
			if child.Kind != yaml.MappingNode {
				child = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
				mapping.Content[i+1] = child
			}
			setNode(child, parts[1:], value)
			return
		}
	}
	keyNode := &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: name}
	if len(parts) == 1 {
		mapping.Content = append(mapping.Content, keyNode, value)
		return
	}
	child := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
	mapping.Content = append(mapping.Content, keyNode, child)
	setNode(child, parts[1:], value)
}

func deleteNode(mapping *yaml.Node, parts []string) bool {
	if mapping.Kind != yaml.MappingNode {
		return false
	}
	name := parts[0]
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value != name {
			continue
		}
		if len(parts) == 1 {
			mapping.Content = append(mapping.Content[:i], mapping.Content[i+2:]...)
			return true
		}
		child := mapping.Content[i+1]
		if deleteNode(child, parts[1:]) && child.Kind == yaml.MappingNode && len(child.Content) == 0 &&
			child.HeadComment == "" && child.FootComment == "" {
			mapping.Content = append(mapping.Content[:i], mapping.Content[i+2:]...)
		}
		return true
	}
	return false
}

// writeFileAtomic prefers temp file + rename in the same directory and falls back to an in-place
// overwrite for single-file bind mounts where renaming across mount points fails.
func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".studio.yaml.*")
	if err == nil {
		tmpName := tmp.Name()
		writeErr := func() error {
			if _, err := tmp.Write(data); err != nil {
				return err
			}
			if err := tmp.Sync(); err != nil {
				return err
			}
			if runtime.GOOS != "windows" {
				if err := tmp.Chmod(mode); err != nil {
					return err
				}
			}
			return tmp.Close()
		}()
		if writeErr == nil {
			if err := os.Rename(tmpName, path); err == nil {
				return nil
			}
		}
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}
