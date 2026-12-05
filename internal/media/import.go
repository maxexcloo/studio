package media

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"path"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

const (
	MaxTitle  = 240
	MaxUpload = 128 << 20
)

var ErrMediaType = errors.New("Studio accepts images and videos")

type readCloser struct {
	io.Reader
	io.Closer
}

// Upload sniffs an uploaded image or video and titles it after filename.
func Upload(input io.ReadCloser, owner int64, filename, source string) (Input, error) {
	body := bufio.NewReaderSize(input, 65536)
	head, _ := body.Peek(512)
	format := strings.Split(http.DetectContentType(head), ";")[0]
	switch {
	case len(head) > 12 && string(head[4:8]) == "ftyp" && strings.Contains(string(head[8:min(32, len(head))]), "avif"):
		format = "image/avif"
	case len(head) > 4 && bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}):
		format = "video/webm"
	case len(head) > 12 && string(head[4:8]) == "ftyp" && format == "application/octet-stream":
		format = "video/mp4"
	}
	kind, _, _ := strings.Cut(format, "/")
	if kind != "image" && kind != "video" {
		input.Close()
		return Input{}, ErrMediaType
	}
	var width, height int
	if kind == "image" {
		peek, _ := body.Peek(body.Size())
		if dims, _, err := image.DecodeConfig(bytes.NewReader(peek)); err == nil {
			width, height = dims.Width, dims.Height
		}
	}
	title := strings.TrimSpace(strings.ToValidUTF8(path.Base(strings.ReplaceAll(filename, "\\", "/")), ""))
	if title == "." || title == "/" {
		title = ""
	}
	if len(title) > MaxTitle {
		title = strings.ToValidUTF8(title[:MaxTitle], "")
	}
	record := store.Media{AccountID: owner, Kind: kind, MIME: format, Params: []byte("{}"), Title: title,
		Width: width, Height: height, Source: source}
	return Input{Record: record, Body: readCloser{Reader: body, Closer: input}}, nil
}

func (f *Files) Import(ctx context.Context, key, legacyID string, input Input) (int64, error) {
	batch, err := f.NewBatch()
	if err != nil {
		input.Body.Close()
		return 0, err
	}
	defer batch.Close()
	if err := batch.Add(ctx, input); err != nil {
		return 0, err
	}
	item := batch.items[0]
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.installPending(ctx, batch, []store.Media{item.record}); err != nil {
		return 0, err
	}
	previous, err := f.db.ImportMedia(ctx, key, legacyID, &item.record)
	if err != nil {
		_ = f.cleanBlob(context.WithoutCancel(ctx), item.record.Path)
		return 0, err
	}
	if previous != "" && previous != item.record.Path {
		if err := f.cleanBlob(ctx, previous); err != nil {
			return item.record.ID, err
		}
	}
	return item.record.ID, nil
}

func (f *Files) Ingest(ctx context.Context, key string, input Input) (store.Media, error) {
	batch, err := f.NewBatch()
	if err != nil {
		input.Body.Close()
		return store.Media{}, err
	}
	defer batch.Close()
	if err := batch.Add(ctx, input); err != nil {
		return store.Media{}, err
	}
	item := batch.items[0]
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.installPending(ctx, batch, []store.Media{item.record}); err != nil {
		return store.Media{}, err
	}
	record := item.record
	created, err := f.db.IngestMedia(ctx, key, &record)
	if err != nil || !created {
		_ = f.cleanBlob(context.WithoutCancel(ctx), item.record.Path)
		return record, err
	}
	f.hub.Publish(record.AccountID, "media.created", record)
	return record, nil
}
