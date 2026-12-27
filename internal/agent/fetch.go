package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/maxexcloo/studio/internal/disk"
)

var transport = &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	ForceAttemptHTTP2:     true,
	TLSHandshakeTimeout:   15 * time.Second,
	ResponseHeaderTimeout: time.Minute,
	IdleConnTimeout:       90 * time.Second,
}

var errStalled = errors.New("the source stopped sending data")

// dropped is a failure worth another attempt: the connection or the source gave way mid-file.
type dropped struct{ error }

// errRefused is a source's 401 or 403: a wrong token or a licence not yet accepted.
var errRefused = errors.New("the source refused access")

func (s *Server) run(ctx context.Context, d *download) {
	defer d.cancel()
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	case <-ctx.Done():
		s.finish(d, ctx.Err())
		return
	}
	s.update(d, func(x *Download) { x.State = Downloading })
	err := s.fetch(ctx, d)
	for _, delay := range s.retries {
		_, isDropped := errors.AsType[dropped](err)
		if !errors.Is(err, errStalled) && !isDropped {
			break
		}
		s.update(d, func(x *Download) { x.Reconnecting, x.Rate = true, 0 })
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			s.finish(d, ctx.Err())
			return
		}
		s.update(d, func(x *Download) { x.Reconnecting = false })
		err = s.fetch(ctx, d)
	}
	s.finish(d, err)
}

func (s *Server) finish(d *download, err error) {
	s.update(d, func(x *Download) {
		x.Finished, x.Reconnecting, x.Rate = time.Now().UnixMilli(), false, 0
		switch {
		case err == nil:
			x.State = Done
		case errors.Is(err, context.Canceled):
			x.State, x.Error = Cancelled, ""
		default:
			x.State, x.Error = Failed, err.Error()
			if errors.Is(err, errRefused) {
				x.Page = sourcePage(d.URL)
			}
		}
	})
}

func isSHA256(value string) bool {
	_, err := hex.DecodeString(value)
	return err == nil && len(value) == 64
}

// headerSHA256 reads a SHA-256 from an ETag-style header value, or "".
func headerSHA256(value string) string {
	value = strings.ToLower(strings.Trim(strings.TrimPrefix(value, "W/"), `"`))
	if isSHA256(value) {
		return value
	}
	return ""
}

// tempName is where a file's download is kept until it is whole.
func tempName(name string) string {
	return path.Join(path.Dir(name), "."+path.Base(name)+tempSuffix)
}

// checkRedirect keeps a download on HTTPS through its redirects.
func checkRedirect(next *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("too many redirects")
	}
	if next.URL.Scheme != "https" && next.URL.Scheme != via[0].URL.Scheme {
		return errors.New("the source redirected away from HTTPS")
	}
	return nil
}

// sourceName asks a source what it calls the file a link downloads, or "": a Civitai download
// link names a version, and the file's name comes with its bytes.
func sourceName(ctx context.Context, source Source, link string) string {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return ""
	}
	if source.Token != "" {
		req.Header.Set("Authorization", "Bearer "+source.Token)
	}
	req.Header.Set("Range", "bytes=0-0")
	res, err := (&http.Client{Transport: transport, CheckRedirect: checkRedirect}).Do(req)
	if err != nil {
		return ""
	}
	res.Body.Close()
	_, params, _ := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
	if params["filename"] == "" {
		return ""
	}
	return path.Base(params["filename"])
}

// fetch streams the file into a temp file beside its target, checks it and renames it into place.
// A temp file left by an interrupted attempt is resumed with a Range request when the result can
// still be checked against a checksum.
func (s *Server) fetch(ctx context.Context, d *download) (err error) {
	root := d.folder.root
	if dir := path.Dir(d.Name); dir != "." {
		if err := root.MkdirAll(dir, 0o755); err != nil {
			return errors.New("could not create the folder")
		}
	}
	temp := tempName(d.Name)
	file, err := root.OpenFile(temp, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return errors.New("could not create the file")
	}
	// keep leaves the temp file for a later attempt to resume.
	keep := false
	defer func() {
		if file != nil {
			file.Close()
		}
		if err != nil && !keep {
			root.Remove(temp)
		}
	}()
	hash := sha256.New()
	offset, err := io.Copy(hash, file)
	if err != nil {
		return errors.New("could not read the partly downloaded file")
	}
	resumable := d.SHA256 != "" || d.source.HuggingFace
	if (!resumable || offset > s.cfg.MaxBytes) && offset > 0 {
		if err := restart(file, hash); err != nil {
			return err
		}
		offset = 0
	}

	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.URL, nil)
	if err != nil {
		return err
	}
	if d.source.Token != "" {
		req.Header.Set("Authorization", "Bearer "+d.source.Token)
	}
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	// Hugging Face answers LFS files with a redirect that names the file's SHA-256 and size.
	var linked http.Header
	client := &http.Client{Transport: transport, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		if err := checkRedirect(next, via); err != nil {
			return err
		}
		if linked == nil && next.Response != nil && next.Response.Header.Get("X-Linked-Etag") != "" {
			linked = next.Response.Header
		}
		return nil
	}}
	res, err := client.Do(req)
	if err != nil {
		keep = s.ctx.Err() != nil || ctx.Err() == nil || resumable
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		return dropped{fmt.Errorf("could not reach the source: %w", errors.Unwrap(err))}
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		if d.source.Token == "" && strings.Contains(d.URL, "civitai.") {
			return fmt.Errorf("%w: Civitai requires an API key to download this file", errRefused)
		}
		return errRefused
	case res.StatusCode == http.StatusNotFound:
		return errors.New("the source has no such file")
	case res.StatusCode == http.StatusPartialContent && offset > 0 && rangeStart(res.Header.Get("Content-Range")) == offset:
	case res.StatusCode == http.StatusOK:
		if offset > 0 {
			if err := restart(file, hash); err != nil {
				return err
			}
			offset = 0
		}
	case res.StatusCode == http.StatusRequestedRangeNotSatisfiable && offset > 0:
		// The partial file no longer fits the source; discard it and let retry start afresh.
		return dropped{fmt.Errorf("the source answered HTTP %d", res.StatusCode)}
	default:
		err := fmt.Errorf("the source answered HTTP %d", res.StatusCode)
		if keep = res.StatusCode >= 500; keep {
			return dropped{err}
		}
		return err
	}
	if linked == nil {
		linked = res.Header
	}

	expected := d.SHA256
	if d.source.HuggingFace {
		published := headerSHA256(linked.Get("X-Linked-Etag"))
		if published == "" {
			published = headerSHA256(res.Header.Get("ETag"))
		}
		if expected != "" && published != "" && published != expected {
			return errors.New("the source's checksum differs from the one requested")
		}
		if expected == "" {
			expected = published
		}
	}
	if offset > 0 && expected == "" {
		return errors.New("the resumed download has no checksum to check; try again")
	}
	total := res.ContentLength
	if total >= 0 {
		total += offset
	}
	if size, err := strconv.ParseInt(linked.Get("X-Linked-Size"), 10, 64); err == nil && size > 0 {
		total = size
	}
	if total > s.cfg.MaxBytes {
		return fmt.Errorf("the file is larger than the %d-byte limit", s.cfg.MaxBytes)
	}
	if free, _, _, ok := disk.Usage(d.folder.path); ok && total-offset > free {
		return fmt.Errorf("not enough space: needs %.1f GB, %.1f GB free",
			float64(total-offset)/gb, float64(free)/gb)
	}
	s.update(d, func(x *Download) {
		x.Total = max(total, 0)
	})

	watchdog := time.AfterFunc(s.stall, func() { stop(errStalled) })
	defer watchdog.Stop()
	progress := &progress{s: s, d: d, watchdog: watchdog, stall: s.stall, received: offset, published: offset, last: time.Now()}
	n, err := io.Copy(io.MultiWriter(file, hash, progress), io.LimitReader(res.Body, s.cfg.MaxBytes-offset+1))
	n += offset
	progress.publish()
	switch {
	case ctx.Err() != nil:
		// A stop, stall or shutdown keeps the partial file when a later attempt can resume it.
		keep = s.ctx.Err() != nil || errors.Is(context.Cause(ctx), errStalled) || resumable
		return context.Cause(ctx)
	case errors.Is(err, syscall.ENOSPC):
		return errors.New("the disk is full")
	case err != nil:
		keep = true
		return dropped{errors.New("the download was interrupted")}
	case n > s.cfg.MaxBytes:
		return fmt.Errorf("the file is larger than the %d-byte limit", s.cfg.MaxBytes)
	case total > 0 && n != total:
		err := errors.New("the download ended early")
		if keep = n < total; keep {
			return dropped{err}
		}
		return err
	}
	if err := file.Sync(); err != nil {
		return errors.New("could not write the file")
	}
	if err := file.Close(); err != nil {
		return errors.New("could not write the file")
	}
	file = nil
	sum := hex.EncodeToString(hash.Sum(nil))
	if expected != "" && sum != expected {
		return errors.New("the file's checksum doesn't match its source")
	}
	s.update(d, func(x *Download) { x.SHA256, x.Verified = sum, expected != "" })
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := root.Lstat(d.Name); err == nil {
		return errors.New("a file with this name appeared while downloading")
	}
	if err := root.Rename(temp, d.Name); err != nil {
		return errors.New("could not move the file into place")
	}
	if d.metadata != nil {
		if err := writeMetadata(root, d.Name, d.metadata); err != nil {
			return errors.New("the file landed, but its metadata couldn't be written")
		}
	}
	return nil
}

// restart empties a partly downloaded file to download it afresh.
func restart(file *os.File, h hash.Hash) error {
	h.Reset()
	if err := file.Truncate(0); err != nil {
		return errors.New("could not write the file")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return errors.New("could not write the file")
	}
	return nil
}

// sourcePage is the page a download link's file is published on, where its licence is accepted,
// or "" for a link of neither Hugging Face's nor Civitai's shape.
func sourcePage(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if repo, _, ok := strings.Cut(u.Path, "/resolve/"); ok {
		return u.Scheme + "://" + u.Host + repo
	}
	if version, ok := strings.CutPrefix(u.Path, "/api/download/models/"); ok {
		return u.Scheme + "://" + u.Host + "/model-versions/" + version
	}
	return ""
}

// rangeStart reads the first byte's offset from a Content-Range header, or -1.
func rangeStart(value string) int64 {
	value, ok := strings.CutPrefix(value, "bytes ")
	start, _, found := strings.Cut(value, "-")
	n, err := strconv.ParseInt(start, 10, 64)
	if !ok || !found || err != nil {
		return -1
	}
	return n
}

// progress counts bytes, resets the stall watchdog and publishes the count and its smoothed rate
// at most once an interval. A move, between disks, has no watchdog.
type progress struct {
	s         *Server
	d         *download
	watchdog  *time.Timer
	stall     time.Duration
	received  int64
	published int64
	rate      float64
	last      time.Time
}

func (p *progress) Write(b []byte) (int, error) {
	p.received += int64(len(b))
	if p.watchdog != nil {
		p.watchdog.Reset(p.stall)
	}
	if time.Since(p.last) >= p.s.interval {
		p.publish()
	}
	return len(b), nil
}

func (p *progress) publish() {
	now := time.Now()
	if seconds := now.Sub(p.last).Seconds(); seconds > 0 {
		rate := float64(p.received-p.published) / seconds
		if p.rate > 0 {
			rate = 0.7*p.rate + 0.3*rate
		}
		p.rate = rate
	}
	p.last, p.published = now, p.received
	received, rate := p.received, int64(p.rate)
	p.s.update(p.d, func(x *Download) { x.Received, x.Rate = received, rate })
}
