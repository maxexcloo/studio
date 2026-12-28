package media

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// partsDir holds, by job, the parts of long clips still being made and the plan they follow, so a
// run Studio's restart cuts goes on from the parts it has.
const partsDir = "parts"

const partsPlan = "plan.json"

// Part is a made part of a long clip: its file, and the ID Radiance made it under.
type Part struct{ ID, Path string }

// PartsDir is where a job keeps its parts.
func (f *Files) PartsDir(job int64) string {
	return filepath.Join(f.root, partsDir, strconv.FormatInt(job, 10))
}

// PartsPlan is the plan SavePartsPlan kept for a job, nil without one.
func (f *Files) PartsPlan(job int64) ([]byte, error) {
	plan, err := os.ReadFile(filepath.Join(f.PartsDir(job), partsPlan))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return plan, err
}

func (f *Files) SavePartsPlan(job int64, plan []byte) error {
	if err := os.MkdirAll(f.PartsDir(job), 0o700); err != nil {
		return err
	}
	return replaceFile(filepath.Join(f.PartsDir(job), partsPlan), func(w io.Writer) error {
		_, err := w.Write(plan)
		return err
	})
}

// SavePart keeps a job's part number n, from 0, which Radiance made as id.
func (f *Files) SavePart(job int64, n int, id string, body io.Reader) error {
	return replaceFile(filepath.Join(f.PartsDir(job), fmt.Sprintf("%03d-%s.mp4", n, url.PathEscape(id))), func(w io.Writer) error {
		_, err := io.Copy(w, body)
		return err
	})
}

// replaceFile writes a file whole or not at all.
func replaceFile(path string, write func(io.Writer) error) error {
	file, err := os.Create(path + ".new")
	if err != nil {
		return err
	}
	if err = errors.Join(write(file), file.Close()); err == nil {
		err = os.Rename(file.Name(), path)
	}
	if err != nil {
		_ = os.Remove(file.Name())
	}
	return err
}

// Parts are the parts a job has made, in order.
func (f *Files) Parts(job int64) ([]Part, error) {
	paths, err := filepath.Glob(filepath.Join(f.PartsDir(job), "*.mp4"))
	slices.Sort(paths)
	parts := make([]Part, len(paths))
	for i, path := range paths {
		_, name, _ := strings.Cut(strings.TrimSuffix(filepath.Base(path), ".mp4"), "-")
		id, unescapeErr := url.PathUnescape(name)
		err = errors.Join(err, unescapeErr)
		parts[i] = Part{id, path}
	}
	return parts, err
}

// InParts are the jobs that have made parts.
func (f *Files) InParts() []int64 {
	paths, _ := filepath.Glob(filepath.Join(f.root, partsDir, "*", "*.mp4"))
	var jobs []int64
	for _, path := range paths {
		if id, parseErr := strconv.ParseInt(filepath.Base(filepath.Dir(path)), 10, 64); parseErr == nil {
			jobs = append(jobs, id)
		}
	}
	return slices.Compact(jobs)
}

// DropParts removes what a settled job kept of its parts.
func (f *Files) DropParts(job int64) error { return os.RemoveAll(f.PartsDir(job)) }

// KeepParts removes the parts of every job but these.
func (f *Files) KeepParts(jobs []int64) error {
	entries, err := os.ReadDir(filepath.Join(f.root, partsDir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	for _, entry := range entries {
		if id, parseErr := strconv.ParseInt(entry.Name(), 10, 64); parseErr == nil && !slices.Contains(jobs, id) {
			err = errors.Join(err, f.DropParts(id))
		}
	}
	return err
}

// EndPicture reads the last frame of a part as PNG, which the next one starts from.
func (f *Files) EndPicture(ctx context.Context, part Part) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	dir, err := os.MkdirTemp(f.root, ".staging-frame-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	target := filepath.Join(dir, "frame.png")
	// The last frame is what remains of the final half second once each frame overwrites it.
	if err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-sseof", "-0.5", "-i", part.Path, "-map", "0:v:0", "-an", "-update", "1", "-f", "image2", target).Run(); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrFrame, err)
	}
	return os.ReadFile(target)
}

// JoinParts gives input a long clip's parts as one MP4, encoded once, each after the first without
// its first frame, which repeats the last of the one before.
func (f *Files) JoinParts(ctx context.Context, parts []Part, input Input) (Input, error) {
	paths := make([]string, len(parts))
	for i, part := range parts {
		paths[i] = part.Path
	}
	pieces, err := readPieces(ctx, paths...)
	if err != nil {
		return input, fmt.Errorf("%w: %w", ErrParts, err)
	}
	for i := range pieces {
		pieces[i].repeats = i > 0
	}
	dir, err := os.MkdirTemp(f.root, ".staging-join-")
	if err != nil {
		return input, err
	}
	joined, size, err := joinPieces(ctx, dir, pieces, pieces[0].fps)
	if err != nil {
		os.RemoveAll(dir)
		return input, fmt.Errorf("%w: %w", ErrParts, err)
	}
	input.Body = joined
	input.Record.Width, input.Record.Height, input.Record.Duration = size.width, size.height, size.duration
	return input, nil
}

// ErrParts is a long clip whose parts Studio made but could not join.
var ErrParts = errors.New("Studio could not join this clip's parts")
