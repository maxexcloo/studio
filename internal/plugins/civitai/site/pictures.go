package site

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// ImageHost serves Civitai's pictures, taking a rendition's options as one path segment.
const ImageHost = "https://image.civitai.com/"

var renditionOptions = regexp.MustCompile(`^(width|original|anim|transcode)=`)

// Thumbnail is Studio's thumbnail of a Civitai picture or video, its edge named so a browser that kept a
// smaller one asks again; a picture elsewhere shows as is.
func Thumbnail(raw string) string {
	if !strings.HasPrefix(raw, ImageHost) {
		return raw
	}
	return "/api/plugins/civitai/thumb?" + url.Values{"edge": {strconv.Itoa(media.RemoteEdge)}, "src": {raw}}.Encode()
}

// rendition is the still Civitai makes of a picture, or of a video's first frame, which
// Studio makes its thumbnail from rather than the original.
func rendition(raw string) string {
	return withOptions(raw, "anim=false,width=800,optimized=true")
}

// withOptions is a Civitai picture or video's address asking for the rendition options name.
func withOptions(raw, options string) string {
	parts := strings.Split(raw, "/")
	for i, part := range parts {
		if renditionOptions.MatchString(part) {
			parts[i] = options
			return strings.Join(parts, "/")
		}
	}
	return strings.Join(append(parts[:len(parts)-1:len(parts)-1], options, parts[len(parts)-1]), "/")
}

type ThumbQuery struct {
	Src   string `json:"-" query:"src"`
	Range string `json:"-" header:"Range"`
}

func (s *Service) Thumb(w http.ResponseWriter, r *http.Request, _ accounts.Account) {
	src := r.URL.Query().Get("src")
	if !strings.HasPrefix(src, ImageHost) || len(src) > 2048 {
		plugin.Problem(w, 400, "Choose a Civitai picture")
		return
	}
	s.Media.RemoteThumb(w, r, src, s.FetchRendition(src))
}

// videoFile tells a Civitai video by its address.
var videoFile = regexp.MustCompile(`(?i)\.(mp4|webm|mov)$`)

// FetchRendition downloads a picture's rendition, keeping at most 32 MiB of it. A video Civitai has
// no still of answers with its small transcode, whose first frame makes the thumbnail.
func (s *Service) FetchRendition(src string) func(context.Context) (io.ReadCloser, error) {
	return func(ctx context.Context) (io.ReadCloser, error) {
		body, err := s.fetchPicture(ctx, rendition(src))
		if _, ok := errors.AsType[refusedError](err); ok && videoFile.MatchString(src) {
			return s.fetchPicture(ctx, withOptions(src, "transcode=true,width=800"))
		}
		return body, err
	}
}

// refusedError is Civitai's answer to a rendition it won't make.
type refusedError int

func (e refusedError) Error() string {
	return fmt.Sprintf("Civitai answered the picture with HTTP %d", int(e))
}

func (s *Service) fetchPicture(ctx context.Context, address string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	res, err := s.Download.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, refusedError(res.StatusCode)
	}
	return struct {
		io.Reader
		io.Closer
	}{io.LimitReader(res.Body, 32<<20), res.Body}, nil
}

// Picture is a Civitai picture or video as a tool looks at it: Civitai's own still of it, or the file
// itself where another host serves it.
func (s *Service) Picture(src string) plugin.Picture {
	if strings.HasPrefix(src, ImageHost) {
		return plugin.Picture{Key: src, Fetch: s.FetchRendition(src)}
	}
	return plugin.Picture{Key: src, Fetch: func(ctx context.Context) (io.ReadCloser, error) { return s.fetchPicture(ctx, src) }}
}
