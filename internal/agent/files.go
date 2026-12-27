package agent

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"strings"
	"time"
)

// rename moves a file to another name in its folder, creating a LoRA's folder as needed; a
// model's fleet entries follow it.
func (s *Server) rename(w http.ResponseWriter, r *http.Request) {
	directory, name := r.PathValue("directory"), r.PathValue("name")
	var req struct {
		Name string `json:"name"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	// A listed file, one in a dot directory included, may move to a name a new file could take.
	if err := cmp.Or(checkListed(directory, name), checkName(directory, req.Name)); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy(directory, name) {
		problem(w, http.StatusConflict, "The file is still downloading")
		return
	}
	f, ok := s.locate(w, directory, r.URL.Query().Get("modelDir"), name)
	if !ok {
		return
	}
	root := f.root
	if s.taken(directory, req.Name) {
		problem(w, http.StatusConflict, "A file with that name already exists")
		return
	}
	if dir := path.Dir(req.Name); dir != "." {
		if err := root.MkdirAll(dir, 0o755); err != nil {
			slog.Error("studio-agent could not create a folder", "directory", directory, "name", dir, "error", err)
			problem(w, http.StatusInternalServerError, "Could not create the folder")
			return
		}
	}
	if err := root.Rename(name, req.Name); err != nil {
		slog.Error("studio-agent could not rename a file", "directory", directory, "name", name, "to", req.Name, "error", err)
		problem(w, http.StatusInternalServerError, "Could not rename the file")
		return
	}
	if directory == "loras" {
		if err := root.Rename(metadataName(name), metadataName(req.Name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			slog.Error("studio-agent could not move a LoRA's metadata", "directory", directory, "name", name, "to", req.Name, "error", err)
			problem(w, http.StatusInternalServerError, "Could not move the LoRA's metadata")
			return
		}
	}
	if directory == "models" && s.fleet != nil {
		if err := s.fleet.rename(f.path, name, req.Name); err != nil {
			slog.Error("studio-agent could not repoint the fleet file", "name", name, "to", req.Name, "error", err)
			problem(w, http.StatusInternalServerError, "Moved the file, but could not repoint the fleet file")
			return
		}
	}
	info, _ := root.Lstat(req.Name)
	file := File{Directory: directory, ModelDir: f.modelDir(directory), Name: req.Name, Path: f.file(req.Name)}
	if info != nil {
		file.Size, file.Modified = info.Size(), info.ModTime().UnixMilli()
	}
	if directory == "loras" {
		file.Metadata = readMetadata(root, req.Name)
	}
	reply(w, http.StatusOK, file)
}

// upload streams the request body into a temp file beside a new file and renames it into place,
// refusing a name that exists or is downloading.
func (s *Server) upload(w http.ResponseWriter, r *http.Request) {
	directory, name := r.PathValue("directory"), r.PathValue("name")
	if err := checkName(directory, name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	tooLarge := fmt.Sprintf("The file is larger than the %d-byte limit", s.cfg.MaxBytes)
	if r.ContentLength > s.cfg.MaxBytes {
		problem(w, http.StatusRequestEntityTooLarge, tooLarge)
		return
	}
	f, ok := s.target(w, directory, r.URL.Query().Get("modelDir"))
	if !ok {
		return
	}
	root := f.root
	s.mu.Lock()
	refused := s.taken(directory, name)
	s.mu.Unlock()
	if refused {
		problem(w, http.StatusConflict, "The file already exists or is downloading")
		return
	}
	if dir := path.Dir(name); dir != "." {
		if err := root.MkdirAll(dir, 0o755); err != nil {
			slog.Error("studio-agent could not create a folder", "directory", directory, "name", dir, "error", err)
			problem(w, http.StatusInternalServerError, "Could not create the folder")
			return
		}
	}
	temp := path.Join(path.Dir(name), "."+path.Base(name)+uploadSuffix)
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		problem(w, http.StatusConflict, "The file is already being written")
		return
	}
	defer root.Remove(temp)
	n, err := io.Copy(file, io.LimitReader(r.Body, s.cfg.MaxBytes+1))
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	switch {
	case err != nil:
		problem(w, http.StatusBadRequest, "The upload was interrupted")
		return
	case n > s.cfg.MaxBytes:
		problem(w, http.StatusRequestEntityTooLarge, tooLarge)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.taken(directory, name) {
		problem(w, http.StatusConflict, "A file with this name appeared while uploading")
		return
	}
	if err := root.Rename(temp, name); err != nil {
		slog.Error("studio-agent could not move an upload into place", "directory", directory, "name", name, "error", err)
		problem(w, http.StatusInternalServerError, "Could not move the file into place")
		return
	}
	reply(w, http.StatusCreated, File{Directory: directory, ModelDir: f.modelDir(directory), Name: name, Path: f.file(name), Size: n, Modified: time.Now().UnixMilli()})
}

// checksum reads a file through and answers its SHA-256.
func (s *Server) checksum(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Directory string `json:"directory"`
		ModelDir  string `json:"modelDir"`
		Name      string `json:"name"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	if err := checkListed(req.Directory, req.Name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	s.mu.Lock()
	busy := s.busy(req.Directory, req.Name)
	s.mu.Unlock()
	if busy {
		problem(w, http.StatusConflict, "The file is still downloading")
		return
	}
	f, ok := s.locate(w, req.Directory, req.ModelDir, req.Name)
	if !ok {
		return
	}
	file, err := f.root.Open(req.Name)
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the file")
		return
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, contextReader{r.Context(), file}); err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the file")
		return
	}
	reply(w, http.StatusOK, map[string]string{"sha256": hex.EncodeToString(hash.Sum(nil))})
}

// contextReader stops reading once its context ends.
type contextReader struct {
	ctx context.Context
	io.Reader
}

func (c contextReader) Read(b []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.Reader.Read(b)
}

// regular answers 404 or 400 unless name is a regular file.
func regular(w http.ResponseWriter, root *os.Root, name string) bool {
	info, err := root.Lstat(name)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		problem(w, http.StatusNotFound, "File not found")
	case err != nil:
		problem(w, http.StatusInternalServerError, "Could not read the file")
	case !info.Mode().IsRegular():
		problem(w, http.StatusBadRequest, "Only regular files can be changed")
	default:
		return true
	}
	return false
}

// metadataName is the JSON file beside a LoRA that holds its facts, in ComfyUI-Lora-Manager's
// format, which Radiance passes through /v1/loras.
func metadataName(name string) string {
	return strings.TrimSuffix(name, path.Ext(name)) + ".metadata.json"
}

// readMetadata reads a LoRA's metadata file, nil when it has none or it isn't a JSON object.
func readMetadata(root *os.Root, name string) json.RawMessage {
	raw, err := root.ReadFile(metadataName(name))
	var object map[string]json.RawMessage
	if err != nil || len(raw) > maxMetadata || json.Unmarshal(raw, &object) != nil {
		return nil
	}
	return raw
}

const maxMetadata = 64 << 10

// writeMetadata replaces a LoRA's metadata file through a temp file; nil removes it.
func writeMetadata(root *os.Root, name string, raw json.RawMessage) error {
	target := metadataName(name)
	if raw == nil {
		if err := root.Remove(target); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	previous, _ := root.ReadFile(target)
	if err := replaceFile(root, target, raw); err != nil {
		return err
	}
	// A host's memory can flip bits on the way to disk.
	if back, err := root.ReadFile(target); err != nil || !bytes.Equal(back, raw) {
		if previous != nil {
			_ = replaceFile(root, target, previous)
		}
		return errors.New("the metadata read back differently")
	}
	return nil
}

// replaceFile writes raw to a temp file beside name and renames it over name.
func replaceFile(root *os.Root, name string, raw []byte) error {
	temp := path.Join(path.Dir(name), "."+path.Base(name)+tempSuffix)
	mode := fs.FileMode(0o644)
	if info, err := root.Stat(name); err == nil {
		mode = info.Mode().Perm()
	}
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	_, err = file.Write(raw)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = root.Rename(temp, name)
	}
	if err != nil {
		_ = root.Remove(temp)
	}
	return err
}

// validMetadata reports whether raw is a JSON object small enough to keep.
func validMetadata(raw json.RawMessage) bool {
	var object map[string]json.RawMessage
	return len(raw) <= maxMetadata && json.Unmarshal(raw, &object) == nil && object != nil
}

// patchMetadata merges a JSON merge patch (RFC 7396) into a LoRA's metadata, so keys Studio
// doesn't know, such as Lora-Manager's own, stay; a null removes a key, and an empty result the file.
func (s *Server) patchMetadata(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if err := checkName("loras", name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	var patch map[string]any
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxMetadata)).Decode(&patch) != nil || patch == nil {
		problem(w, http.StatusBadRequest, "Give the change as a JSON object")
		return
	}
	root := s.folders["loras"][0].root
	s.mu.Lock()
	defer s.mu.Unlock()
	if !regular(w, root, name) {
		return
	}
	current := map[string]any{}
	if raw := readMetadata(root, name); raw != nil {
		_ = json.Unmarshal(raw, &current)
	}
	merged := merge(current, patch)
	var raw json.RawMessage
	if len(merged) > 0 {
		raw, _ = json.MarshalIndent(merged, "", "  ")
		raw = append(raw, '\n')
	}
	if len(raw) > maxMetadata {
		problem(w, http.StatusBadRequest, "The metadata is too large")
		return
	}
	if err := writeMetadata(root, name, raw); err != nil {
		problem(w, http.StatusInternalServerError, "Could not write the metadata")
		return
	}
	reply(w, http.StatusOK, merged)
}

func merge(target, patch map[string]any) map[string]any {
	for key, v := range patch {
		switch v := v.(type) {
		case nil:
			delete(target, key)
		case map[string]any:
			inner, _ := target[key].(map[string]any)
			if inner == nil {
				inner = map[string]any{}
			}
			target[key] = merge(inner, v)
		default:
			target[key] = v
		}
	}
	return target
}
