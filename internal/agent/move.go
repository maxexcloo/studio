package agent

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/maxexcloo/studio/internal/disk"
	"go.yaml.in/yaml/v4"
)

const gb = 1 << 30

// startMove copies a model file to another models folder. The old file stays, and stays loaded,
// until Studio has had Radiance take the new path, so a failure at any point loses nothing.
func (s *Server) startMove(w http.ResponseWriter, r *http.Request) {
	var req Move
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || req.To == "" {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	if err := checkName("models", req.Name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	to, ok := s.target(w, "models", req.To)
	if !ok {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy("models", req.Name) {
		problem(w, http.StatusConflict, "The file is still downloading or moving")
		return
	}
	from, ok := s.locate(w, "models", req.From, req.Name)
	if !ok {
		return
	}
	if _, err := to.root.Lstat(req.Name); err == nil {
		problem(w, http.StatusConflict, "That folder already has a file with this name")
		return
	}
	if s.fleet == nil {
		problem(w, http.StatusConflict, "Moving a model needs Radiance's fleet file, so its entry can follow it")
		return
	}
	named, err := s.fleet.paths()
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the fleet file")
		return
	}
	// An entry that sees the folder at another path gives no way to tell what the new path would be.
	if i := slices.IndexFunc(named, func(p string) bool {
		return p != from.file(req.Name) && strings.HasSuffix(p, "/"+req.Name) && !s.fleet.inAnother(from.path, req.Name, p)
	}); i >= 0 {
		problem(w, http.StatusConflict, "Radiance's fleet file names this file "+named[i]+"; mount the models folders at the same paths for both")
		return
	}
	info, err := from.root.Lstat(req.Name)
	if err != nil {
		problem(w, http.StatusInternalServerError, "Could not read the file")
		return
	}
	if free, _, _, ok := disk.Usage(to.path); ok && info.Size() > free {
		problem(w, http.StatusConflict, fmt.Sprintf("Not enough space: needs %.1f GB, %.1f GB free", float64(info.Size())/gb, float64(free)/gb))
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	d := &download{folder: to, cancel: cancel, changed: make(chan struct{}), settled: make(chan error, 1),
		Download: Download{ID: rand.Text(), Directory: "models", ModelDir: to.path, From: from.path, Name: req.Name, Path: to.file(req.Name),
			State: Queued, Total: info.Size(), Started: time.Now().UnixMilli()}}
	s.begin(w, d, func() {
		defer cancel()
		s.finish(d, s.move(ctx, d, from))
	})
}

// move copies the file, checks the copy and waits for Studio to settle it, then removes the old
// file or, when Radiance can't use the copy, the copy.
func (s *Server) move(ctx context.Context, d *download, from folder) error {
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if err := s.copy(ctx, d, from); err != nil {
		return err
	}
	s.update(d, func(x *Download) { x.State, x.Rate = Copied, 0 })
	var reason error
	select {
	case reason = <-d.settled:
	case <-ctx.Done():
		reason = ctx.Err()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	remove, kept := from, d.folder
	if reason != nil {
		remove, kept = d.folder, from
	}
	// Whatever Studio says, a file the fleet file names stays, as does the only copy left.
	named, err := s.fleet.paths()
	if err == nil && slices.Contains(named, remove.file(d.Name)) {
		err = errors.New("the fleet file names it")
	}
	if err == nil {
		_, err = kept.root.Lstat(d.Name)
	}
	if err == nil {
		err = remove.root.Remove(d.Name)
	}
	if err != nil {
		slog.Error("studio-agent kept a moved file's other copy", "path", remove.file(d.Name), "reason", reason, "error", err)
		left := "the copy in " + remove.path + " was kept"
		if reason != nil && !errors.Is(reason, context.Canceled) {
			left = reason.Error() + "; " + left
		}
		return errors.New(left)
	}
	return reason
}

// copy writes the file to a temp file in its new folder, reads that back against what was read, as
// a host's memory can flip bits on the way to disk, and renames it into place.
func (s *Server) copy(ctx context.Context, d *download, from folder) error {
	source, err := from.root.Open(d.Name)
	if err != nil {
		return errors.New("could not read the file")
	}
	defer source.Close()
	info, err := source.Stat()
	if err != nil {
		return errors.New("could not read the file")
	}
	root, temp := d.folder.root, path.Join(path.Dir(d.Name), "."+path.Base(d.Name)+uploadSuffix)
	file, err := root.OpenFile(temp, os.O_RDWR|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
	if err != nil {
		return errors.New("could not create the file")
	}
	// Once renamed there is no temp file left to remove.
	defer root.Remove(temp)
	defer file.Close()

	s.update(d, func(x *Download) { x.State, x.Total = Downloading, info.Size() })
	read := func(from io.Reader, to ...io.Writer) (string, error) {
		hash := sha256.New()
		p := &progress{s: s, d: d, last: time.Now()}
		n, err := io.Copy(io.MultiWriter(append(to, hash, p)...), contextReader{ctx, from})
		p.publish()
		if err == nil && n != info.Size() {
			err = errors.New("the file changed while it was read")
		}
		return hex.EncodeToString(hash.Sum(nil)), err
	}
	sum, err := read(source, file)
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(err, syscall.ENOSPC):
		return errors.New("the disk is full")
	case err != nil:
		slog.Error("studio-agent could not copy a file", "path", filepath.Join(from.path, d.Name), "error", err)
		return errors.New("could not copy the file")
	}
	if err := file.Sync(); err != nil {
		return errors.New("could not write the file")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return errors.New("could not read the copy")
	}
	s.update(d, func(x *Download) { x.State, x.Received, x.Rate = Checking, 0, 0 })
	switch back, err := read(file); {
	case ctx.Err() != nil:
		return ctx.Err()
	case err != nil:
		return errors.New("could not read the copy")
	case back != sum:
		return errors.New("the copy read back differently")
	}
	s.update(d, func(x *Download) { x.SHA256, x.Verified = sum, true })
	// Files keeps the date a person knows it by.
	_ = root.Chtimes(temp, info.ModTime(), info.ModTime())

	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := root.Lstat(d.Name); err == nil {
		return errors.New("a file with this name appeared while moving")
	}
	if err := root.Rename(temp, d.Name); err != nil {
		return errors.New("could not move the file into place")
	}
	// The old file goes next, so the new name must be on disk first.
	if err := syncFolder(root); err != nil {
		_ = root.Remove(d.Name)
		return errors.New("could not write the folder")
	}
	return nil
}

func syncFolder(root *os.Root) error {
	// Windows can't sync a folder.
	if runtime.GOOS == "windows" {
		return nil
	}
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	return cmp.Or(dir.Sync(), dir.Close())
}

// copied finds a move whose copy is in place and waiting for Studio.
func (s *Server) copied(w http.ResponseWriter, r *http.Request) (*download, Download, bool) {
	d, ok := s.lookup(w, r)
	if !ok {
		return nil, Download{}, false
	}
	current, _ := s.snapshot(d)
	if current.State != Copied {
		problem(w, http.StatusConflict, "The file isn't waiting to finish moving")
		return nil, Download{}, false
	}
	return d, current, true
}

// repointMove names the copy's path in every fleet entry that named the old file's; with
// ?preview=1 it answers the text it would write instead.
func (s *Server) repointMove(w http.ResponseWriter, r *http.Request) {
	_, d, ok := s.copied(w, r)
	if !ok {
		return
	}
	s.change(w, r, func(models *yaml.Node, _ []byte) (int, error) {
		eachModel(models, func(model *yaml.Node) {
			if filepath.Clean(model.Value) == filepath.Join(d.From, d.Name) {
				model.Value = d.Path
			}
		})
		return 0, nil
	})
}

// finishMove takes Studio's word on whether Radiance took the new path, and answers how the move ended.
func (s *Server) finishMove(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Error string `json:"error"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req) != nil {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	d, _, ok := s.copied(w, r)
	if !ok {
		return
	}
	var reason error
	if req.Error != "" {
		reason = errors.New(req.Error)
	}
	select {
	case d.settled <- reason:
	default:
		problem(w, http.StatusConflict, "The move is already finishing")
		return
	}
	<-s.ended(d)
	current, _ := s.snapshot(d)
	reply(w, http.StatusOK, current)
}
