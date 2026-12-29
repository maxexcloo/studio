package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Thumbnails of other sites' pictures (Civitai, Reddit) are made once, shared by every account
// and kept up to remoteKeep of them, the least recently made going first.
const (
	remoteDir  = ".remote-thumbs"
	remoteKeep = 10000
	// RemoteEdge is their long edge: enough for a portrait picture across a phone or a feed's column.
	RemoteEdge = 1280
)

// remoteRetry is the wait before a failed thumbnail's second try; the third waits twice it.
var remoteRetry = 500 * time.Millisecond

type remoteThumbs struct {
	mu     sync.Mutex
	making map[string]chan struct{}
	made   int
	// warming holds a place for each thumbnail made ahead of its request, four at a time.
	warming chan struct{}
	// limit bounds concurrent remote fetches across direct and warm requests.
	limit chan struct{}
	// encode bounds ffmpeg/libwebp transcodes when a remote picture isn't already a static WebP.
	encode  chan struct{}
	pruning atomic.Bool
}

// RemoteThumb answers with a WebP thumbnail of the picture fetch reads, made on first request and
// cached under key. The answer never changes for a key, so browsers keep it.
func (f *Files) RemoteThumb(w http.ResponseWriter, r *http.Request, key string, fetch func(context.Context) (io.ReadCloser, error)) {
	path, err := f.WarmRemoteThumb(r.Context(), key, fetch)
	if err != nil {
		slog.Warn("Studio could not make a remote thumbnail", "key", key, "error", err)
		http.Error(w, ErrThumbnail.Error(), http.StatusBadGateway)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Vary", "Cookie")
	w.Header().Set("Content-Type", "image/webp")
	http.ServeFile(w, r, path)
}

// WarmRemoteThumbs makes the thumbnails of a listing just answered in the background, a few at a
// time, so they are ready when its tiles ask; a later listing waits for room.
func (f *Files) WarmRemoteThumbs(ctx context.Context, keys []string, fetch func(key string) func(context.Context) (io.ReadCloser, error)) {
	go func() {
		for _, key := range keys {
			select {
			case f.remote.warming <- struct{}{}:
			case <-ctx.Done():
				return
			}
			go func() {
				defer func() { <-f.remote.warming }()
				if _, err := f.WarmRemoteThumb(ctx, key, fetch(key)); err != nil {
					slog.Warn("Studio could not make a remote thumbnail", "key", key, "error", err)
				}
			}()
		}
	}()
}

func remoteName(key string) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "%d %s", RemoteEdge, key))
	return hex.EncodeToString(sum[:])
}

// RemoteThumbSize is the size of the thumbnail kept for key, or zero while there is none.
func (f *Files) RemoteThumbSize(key string) (width, height int) {
	width, height, _ = webpSize(filepath.Join(f.root, remoteDir, remoteName(key)+".webp"))
	return width, height
}

// WarmRemoteThumb makes the thumbnail RemoteThumb serves for key, unless it is made already, and
// names its file. Requests for one key wait for the first to make it.
func (f *Files) WarmRemoteThumb(ctx context.Context, key string, fetch func(context.Context) (io.ReadCloser, error)) (string, error) {
	name := remoteName(key)
	dir := filepath.Join(f.root, remoteDir)
	path := filepath.Join(dir, name+".webp")
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	f.remote.mu.Lock()
	if f.remote.making == nil {
		f.remote.making = map[string]chan struct{}{}
	}
	done, busy := f.remote.making[name]
	if !busy {
		done = make(chan struct{})
		f.remote.making[name] = done
	}
	f.remote.mu.Unlock()
	if busy {
		select {
		case <-done:
		case <-ctx.Done():
			return "", ctx.Err()
		}
		if _, err := os.Stat(path); err != nil {
			return "", ErrThumbnail
		}
		return path, nil
	}
	defer func() {
		f.remote.mu.Lock()
		close(f.remote.making[name])
		delete(f.remote.making, name)
		f.remote.made++
		prune := f.remote.made%256 == 0
		f.remote.mu.Unlock()
		if prune && f.remote.pruning.CompareAndSwap(false, true) {
			go func() {
				defer f.remote.pruning.Store(false)
				pruneRemote(dir)
			}()
		}
	}()
	// Another request may have made it between the first look and taking its place.
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	// A host that drops a connection usually answers the next one.
	if f.remote.limit != nil {
		select {
		case f.remote.limit <- struct{}{}:
			defer func() { <-f.remote.limit }()
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	err := f.makeRemoteThumb(ctx, dir, name, fetch)
	for try := 1; err != nil && try < 3; try++ {
		select {
		case <-time.After(time.Duration(try) * remoteRetry):
		case <-ctx.Done():
			return "", ctx.Err()
		}
		err = f.makeRemoteThumb(ctx, dir, name, fetch)
	}
	return path, err
}

// RemoteThumbData returns the WebP bytes of the remote thumbnail for key, making it if needed,
// refusing one larger than limit.
func (f *Files) RemoteThumbData(ctx context.Context, key string, fetch func(context.Context) (io.ReadCloser, error), limit int64) ([]byte, error) {
	path, err := f.WarmRemoteThumb(ctx, key, fetch)
	if err != nil {
		return nil, err
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, ErrLargeThumbnail
	}
	return data, nil
}

// makeRemoteThumb fetches a picture, or a video for its first frame, and writes its thumbnail.
func (f *Files) makeRemoteThumb(ctx context.Context, dir, name string, fetch func(context.Context) (io.ReadCloser, error)) error {
	body, err := fetch(ctx)
	if err != nil {
		return err
	}
	defer body.Close()
	source, err := os.CreateTemp(dir, ".source-")
	if err != nil {
		return err
	}
	defer os.Remove(source.Name())
	_, err = io.Copy(source, body)
	if closeErr := source.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	dest := filepath.Join(dir, name+".webp")
	// Skip ffmpeg when upstream already served a static WebP within RemoteEdge (as Civitai's CDN does).
	if isStaticWebPWithin(source.Name(), RemoteEdge) {
		_ = os.Chmod(source.Name(), 0o600)
		return os.Rename(source.Name(), dest)
	}
	if f.remote.encode != nil {
		select {
		case f.remote.encode <- struct{}{}:
			defer func() { <-f.remote.encode }()
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	made := filepath.Join(dir, ".made-"+name+".webp")
	defer os.Remove(made)
	if err := f.remoteThumbnail(ctx, source.Name(), made); err != nil {
		return err
	}
	return os.Rename(made, dest)
}

// isStaticWebPWithin reports whether path starts with a static (non-animated) WebP header whose
// canvas dimensions fit inside maxEdge × maxEdge.
func isStaticWebPWithin(path string, maxEdge int) bool {
	w, h, animated := webpSize(path)
	return !animated && w > 0 && h > 0 && w <= maxEdge && h <= maxEdge
}

// webpSize reads a WebP's canvas from its header, zero for any other file.
func webpSize(path string) (w, h int, animated bool) {
	file, err := os.Open(path)
	if err != nil {
		return 0, 0, false
	}
	defer file.Close()
	var hdr [30]byte
	n, err := io.ReadFull(file, hdr[:])
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
		return 0, 0, false
	}
	if n < 25 || !bytes.Equal(hdr[0:4], []byte("RIFF")) || !bytes.Equal(hdr[8:12], []byte("WEBP")) {
		return 0, 0, false
	}
	switch string(hdr[12:16]) {
	case "VP8 ":
		if n < 30 || hdr[23] != 0x9d || hdr[24] != 0x01 || hdr[25] != 0x2a {
			return 0, 0, false
		}
		w = int(binary.LittleEndian.Uint16(hdr[26:28]) & 0x3fff)
		h = int(binary.LittleEndian.Uint16(hdr[28:30]) & 0x3fff)
	case "VP8L":
		if hdr[20] != 0x2f {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(hdr[21:25])
		w = int(bits&0x3fff) + 1
		h = int((bits>>14)&0x3fff) + 1
	case "VP8X":
		if n < 30 {
			return 0, 0, false
		}
		animated = hdr[20]&0x02 != 0
		w = (int(hdr[24]) | int(hdr[25])<<8 | int(hdr[26])<<16) + 1
		h = (int(hdr[27]) | int(hdr[28])<<8 | int(hdr[29])<<16) + 1
	}
	return w, h, animated
}

// pruneRemote removes the oldest thumbnails beyond remoteKeep.
func pruneRemote(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) <= remoteKeep {
		return
	}
	type made struct {
		name string
		at   time.Time
	}
	files := make([]made, 0, len(entries))
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() {
			files = append(files, made{entry.Name(), info.ModTime()})
		}
	}
	slices.SortFunc(files, func(a, b made) int { return a.at.Compare(b.at) })
	for _, file := range files[:max(len(files)-remoteKeep, 0)] {
		os.Remove(filepath.Join(dir, file.name))
	}
}
