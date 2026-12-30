package media

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

const MaxUpload = 128 << 20

// UploadTime is how long an upload of up to four maximum-size files may take to arrive, past the
// server's usual read deadline.
const UploadTime = 15 * time.Minute

var ErrMediaType = errors.New("Studio accepts images, videos and audio")

// heic matches the brands of a HEIC photo, as phones and Macs save them.
var heic = regexp.MustCompile("hei[cx]|mif1")

// jpegFromHEIC rewrites a staged HEIC photo as an upright JPEG, which every browser shows.
func jpegFromHEIC(ctx context.Context, file string) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	target := file + ".jpg"
	defer os.Remove(target)
	// Without a stream chosen, ffmpeg joins the tiles a phone splits a photo into.
	if err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
		"-threads", "1", "-i", file, "-frames:v", "1", "-q:v", "2", "-f", "mjpeg", target).Run(); err != nil {
		return fmt.Errorf("read HEIC photo: %w", err)
	}
	return os.Rename(target, file)
}

type readCloser struct {
	io.Reader
	io.Closer
}

// Upload sniffs an uploaded image, video or audio file, titles it after filename and records where it came from.
func Upload(input io.ReadCloser, owner int64, filename string, from provenance.Origin) (Input, error) {
	body := bufio.NewReaderSize(input, 65536)
	head, _ := body.Peek(512)
	format, _, _ := strings.Cut(http.DetectContentType(head), ";")
	switch {
	case len(head) > 12 && string(head[4:8]) == "ftyp" && strings.Contains(string(head[8:min(32, len(head))]), "avif"):
		format = "image/avif"
	case len(head) > 12 && string(head[4:8]) == "ftyp" && heic.Match(head[8:min(32, len(head))]):
		format = "image/heic"
	case len(head) > 4 && bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}):
		format = "video/webm"
	case len(head) > 12 && string(head[4:8]) == "ftyp" && string(head[8:12]) == "M4A ":
		format = "audio/mp4"
	case len(head) > 12 && string(head[4:8]) == "ftyp" && format == "application/octet-stream":
		format = "video/mp4"
	case len(head) > 4 && string(head[:4]) == "fLaC":
		format = "audio/flac"
	case format == "application/ogg":
		format = "audio/ogg"
	}
	kind, _, _ := strings.Cut(format, "/")
	if kind != "image" && kind != "video" && kind != "audio" {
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
	name := strings.TrimSpace(strings.ToValidUTF8(path.Base(strings.ReplaceAll(filename, "\\", "/")), ""))
	if name == "." || name == ".." || name == "/" {
		name = ""
	}
	if format == "image/heic" && name != "" {
		// Staging keeps the photo as a JPEG, so it downloads under a name that opens.
		name = strings.TrimSuffix(name, path.Ext(name)) + ".jpg"
	}
	title := name
	if len(title) > items.MaxTitle {
		title = strings.ToValidUTF8(title[:items.MaxTitle], "")
	}
	var params []byte
	if name != "" {
		params, _ = json.Marshal(map[string]string{"fileName": name})
	}
	record := items.Media{AccountID: owner, Kind: kind, MIME: format, SourceMetadata: params, Title: title,
		Width: width, Height: height, Origin: from.Kind, OriginRef: from.Ref, OriginDetail: from.Detail}
	return Input{Record: record, Body: readCloser{Reader: body, Closer: input}}, nil
}

// Receive adds an uploaded or fetched image, video or audio file to the account's gallery.
func (f *Files) Receive(ctx context.Context, body io.ReadCloser, account int64, filename string, from provenance.Origin) (items.Media, error) {
	input, err := Upload(body, account, filename, from)
	if err != nil {
		return items.Media{}, err
	}
	return f.Ingest(ctx, "", input)
}

// Ingest adds one item once per key; an empty key means the account and content, so the same upload or import is never added twice.
func (f *Files) Ingest(ctx context.Context, key string, input Input) (items.Media, error) {
	batch, err := f.NewBatch()
	if err != nil {
		input.Body.Close()
		return items.Media{}, err
	}
	defer batch.Close()
	if err := batch.Add(ctx, input); err != nil {
		return items.Media{}, err
	}
	if err := batch.finish(ctx); err != nil {
		return items.Media{}, err
	}
	item := batch.items[0]
	f.mu.Lock()
	if err := f.installPending(ctx, batch, []items.Media{item.record}); err != nil {
		f.mu.Unlock()
		return items.Media{}, err
	}
	record := item.record
	created, err := f.db.Items.IngestMedia(ctx, cmp.Or(key, fmt.Sprintf("%d:%s", record.AccountID, path.Base(record.Path))), &record)
	if err != nil || !created {
		_ = f.cleanBlob(context.WithoutCancel(ctx), item.record.Path)
		f.mu.Unlock()
		return record, err
	}
	f.mu.Unlock()
	f.queueDisplays(record)
	items.MediaCreated.Publish(f.hub.Publish, record.AccountID, record)
	return record, nil
}
