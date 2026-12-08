package civitai

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// imageHost serves Civitai's pictures, taking a rendition's options as one path segment.
const imageHost = "https://image.civitai.com/"

var renditionOptions = regexp.MustCompile(`^(width|original|anim|transcode)=`)

// thumbnail is Studio's thumbnail of a Civitai picture or video; a picture elsewhere shows as is.
func thumbnail(raw string) string {
	if !strings.HasPrefix(raw, imageHost) {
		return raw
	}
	return "/api/plugins/civitai/thumb?" + url.Values{"src": {raw}}.Encode()
}

// rendition is the small still Civitai makes of a picture, or of a video's first frame, which
// Studio makes its thumbnail from rather than the original.
func rendition(raw string) string {
	parts := strings.Split(raw, "/")
	options := "anim=false,width=450,optimized=true"
	for i, part := range parts {
		if renditionOptions.MatchString(part) {
			parts[i] = options
			return strings.Join(parts, "/")
		}
	}
	return strings.Join(append(parts[:len(parts)-1:len(parts)-1], options, parts[len(parts)-1]), "/")
}

func (s *service) thumb(w http.ResponseWriter, r *http.Request, _ store.Account) {
	src := r.URL.Query().Get("src")
	if !strings.HasPrefix(src, imageHost) || len(src) > 2048 {
		plugin.Problem(w, 400, "Choose a Civitai picture")
		return
	}
	s.Media.RemoteThumb(w, r, src, fetchRendition(src))
}

// fetchRendition downloads a picture's rendition, keeping at most 32 MiB of it.
func fetchRendition(src string) func(context.Context) (io.ReadCloser, error) {
	return func(ctx context.Context) (io.ReadCloser, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, rendition(src), nil)
		if err != nil {
			return nil, err
		}
		res, err := remote.PublicMediaClient.Do(req)
		if err != nil {
			return nil, err
		}
		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			return nil, fmt.Errorf("Civitai answered the picture with HTTP %d", res.StatusCode)
		}
		return struct {
			io.Reader
			io.Closer
		}{io.LimitReader(res.Body, 32<<20), res.Body}, nil
	}
}
