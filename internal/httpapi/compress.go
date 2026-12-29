package httpapi

import (
	"compress/gzip"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// compressFrom is the smallest body worth compressing.
const compressFrom = 1 << 10

var gzipWriters = sync.Pool{New: func() any {
	// The fastest level still shrinks Studio's JSON several times over, and takes little time doing it.
	w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
	return w
}}

// compressed gzips the JSON and text next answers. Event streams, media, partial content and small
// bodies go out as they are.
func compressed(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead || r.Header.Get("Range") != "" || !acceptsEncoding(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}
		c := &compressor{ResponseWriter: w}
		// A handler that panics has its answer cut short, so nothing ends it here.
		next.ServeHTTP(c, r)
		c.finish()
	})
}

// compressible reports whether a response of this type shrinks and is not a stream.
func compressible(contentType string) bool {
	kind, _, err := mime.ParseMediaType(contentType)
	if err != nil || kind == "text/event-stream" {
		return false
	}
	return kind == "application/json" || strings.HasSuffix(kind, "+json") || strings.HasPrefix(kind, "text/")
}

// compressor holds back the start of an answer until it is long enough to compress.
type compressor struct {
	http.ResponseWriter
	status int
	// held is the start of a body that may yet prove too small.
	held []byte
	gzip *gzip.Writer
	// plain says the answer goes out as it is.
	plain bool
}

// Unwrap lets http.ResponseController reach the connection's deadlines.
func (c *compressor) Unwrap() http.ResponseWriter { return c.ResponseWriter }

func (c *compressor) WriteHeader(status int) {
	if status < 200 {
		c.ResponseWriter.WriteHeader(status)
		return
	}
	if c.status != 0 {
		return
	}
	c.status = status
	header := c.Header()
	small := false
	if length, err := strconv.Atoi(header.Get("Content-Length")); err == nil {
		small = length < compressFrom
	}
	shrinks := compressible(header.Get("Content-Type")) && header.Get("Content-Encoding") == ""
	if shrinks || status == http.StatusNotModified {
		header.Add("Vary", "Accept-Encoding")
	}
	if !shrinks || small || status == http.StatusNoContent || status == http.StatusPartialContent || status == http.StatusNotModified {
		c.plain = true
		c.ResponseWriter.WriteHeader(status)
	}
}

func (c *compressor) Write(data []byte) (int, error) {
	if c.status == 0 {
		c.WriteHeader(http.StatusOK)
	}
	switch {
	case c.plain:
		return c.ResponseWriter.Write(data)
	case c.gzip != nil:
		return c.gzip.Write(data)
	case len(c.held)+len(data) < compressFrom:
		c.held = append(c.held, data...)
		return len(data), nil
	}
	c.Header().Del("Content-Length")
	c.Header().Set("Content-Encoding", "gzip")
	c.ResponseWriter.WriteHeader(c.status)
	c.gzip = gzipWriters.Get().(*gzip.Writer)
	c.gzip.Reset(c.ResponseWriter)
	if len(c.held) > 0 {
		if _, err := c.gzip.Write(c.held); err != nil {
			return 0, err
		}
		c.held = nil
	}
	return c.gzip.Write(data)
}

// ReadFrom keeps the connection's own copy, which sends a file without reading it into memory.
func (c *compressor) ReadFrom(from io.Reader) (int64, error) {
	if c.plain {
		return io.Copy(c.ResponseWriter, from)
	}
	return io.Copy(struct{ io.Writer }{c}, from)
}

// FlushError sends what is written so far; a body flushed while still small goes out as it is.
func (c *compressor) FlushError() error {
	if c.status == 0 {
		c.WriteHeader(http.StatusOK)
	}
	if c.gzip != nil {
		if err := c.gzip.Flush(); err != nil {
			return err
		}
	} else if err := c.release(); err != nil {
		return err
	}
	return http.NewResponseController(c.ResponseWriter).Flush()
}

func (c *compressor) Flush() { _ = c.FlushError() }

// release sends a held body as it is, with everything after it.
func (c *compressor) release() error {
	if c.plain || c.status == 0 {
		return nil
	}
	c.plain = true
	c.ResponseWriter.WriteHeader(c.status)
	_, err := c.ResponseWriter.Write(c.held)
	c.held = nil
	return err
}

func (c *compressor) finish() {
	if c.gzip == nil {
		_ = c.release()
		return
	}
	_ = c.gzip.Close()
	c.gzip.Reset(io.Discard)
	gzipWriters.Put(c.gzip)
	c.gzip = nil
}
