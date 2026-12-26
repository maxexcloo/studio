package reddit

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// redgifs finds a RedGIFs clip's file through RedGIFs' own API. Redlib does the same on its
// `/redgifs/<id>` path but keeps a token for a day after RedGIFs stops taking it, so every clip
// fails until it restarts; its `/redgifs/<file>` path, which needs no token, keeps working.
type redgifs struct {
	api    string
	client *http.Client

	mu     sync.Mutex
	token  string
	files  map[string]string
	flight singleflight.Group
	// limited is when RedGIFs next takes a request, after it answered that there were too many.
	limited time.Time
}

func newRedgifs() *redgifs {
	return &redgifs{api: "https://api.redgifs.com", client: &http.Client{Timeout: 15 * time.Second}, files: map[string]string{}}
}

// redgifsClip is a clip by its ID, as a listing names it; redgifsFile is its file's name.
var redgifsClip = regexp.MustCompile(`^/redgifs/([A-Za-z0-9]+)$`)
var redgifsFile = regexp.MustCompile(`^[\w-]+\.mp4$`)

// path turns a clip's `/redgifs/<id>` into its `/redgifs/<file>`, which Redlib passes on without
// a lookup of its own. Any other path, or a clip RedGIFs doesn't answer for, stays as it is.
func (g *redgifs) path(ctx context.Context, path string) string {
	m := redgifsClip.FindStringSubmatch(path)
	if m == nil {
		return path
	}
	file, err := g.file(ctx, strings.ToLower(m[1]))
	if err != nil {
		slog.Warn("RedGIFs lookup failed; leaving the clip to Redlib", "error", err)
		return path
	}
	return "/redgifs/" + file
}

// file names a clip's HD file, or its SD one. Lookups avoid holding mu across HTTP calls and
// deduplicate concurrent lookups for the same clip ID or auth token.
func (g *redgifs) file(ctx context.Context, id string) (string, error) {
	g.mu.Lock()
	if file := g.files[id]; file != "" {
		g.mu.Unlock()
		return file, nil
	}
	if wait := time.Until(g.limited); wait > 0 {
		g.mu.Unlock()
		return "", fmt.Errorf("RedGIFs takes no requests for another %s", wait.Round(time.Second))
	}
	g.mu.Unlock()

	resCh := g.flight.DoChan("clip:"+id, func() (any, error) {
		fctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		g.mu.Lock()
		if file := g.files[id]; file != "" {
			g.mu.Unlock()
			return file, nil
		}
		token := g.token
		g.mu.Unlock()

		var found struct {
			Gif struct {
				URLs struct{ HD, SD string } `json:"urls"`
			} `json:"gif"`
		}
		token, status, err := g.get(fctx, token, "/v2/gifs/"+id, &found)
		if status == http.StatusUnauthorized {
			// RedGIFs stops taking a token before it expires, such as when the address it was issued to changes.
			g.mu.Lock()
			if g.token == token {
				g.token = ""
			}
			g.mu.Unlock()
			token, status, err = g.get(fctx, "", "/v2/gifs/"+id, &found)
		}
		if err != nil {
			return "", err
		}
		if status != http.StatusOK {
			return "", fmt.Errorf("RedGIFs returned HTTP %d", status)
		}
		link := found.Gif.URLs.HD
		if link == "" {
			link = found.Gif.URLs.SD
		}
		file := link[strings.LastIndex(link, "/")+1:]
		if !redgifsFile.MatchString(file) {
			return "", fmt.Errorf("RedGIFs named no video file")
		}
		g.mu.Lock()
		if len(g.files) >= 5000 {
			clear(g.files)
		}
		g.files[id] = file
		g.mu.Unlock()
		return file, nil
	})
	select {
	case res := <-resCh:
		if res.Err != nil {
			return "", res.Err
		}
		return res.Val.(string), nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// get reads one of the API's answers with the temporary token, asking for one first when none is held.
func (g *redgifs) get(ctx context.Context, token, path string, into any) (string, int, error) {
	if token == "" {
		v, err, _ := g.flight.Do("auth", func() (any, error) {
			g.mu.Lock()
			if g.token != "" {
				tok := g.token
				g.mu.Unlock()
				return tok, nil
			}
			g.mu.Unlock()
			var auth struct{ Token string }
			if status, err := g.request(ctx, "/v2/auth/temporary", "", &auth); err != nil || status != http.StatusOK || auth.Token == "" {
				return "", fmt.Errorf("RedGIFs issued no token (HTTP %d): %v", status, err)
			}
			g.mu.Lock()
			g.token = auth.Token
			g.mu.Unlock()
			return auth.Token, nil
		})
		if err != nil {
			return "", 0, err
		}
		token = v.(string)
	}
	status, err := g.request(ctx, path, token, into)
	return token, status, err
}

func (g *redgifs) request(ctx context.Context, path, token string, into any) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.api+path, nil)
	if err != nil {
		return 0, err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := g.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		after, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		g.mu.Lock()
		g.limited = time.Now().Add(time.Duration(max(after, 60)) * time.Second)
		g.mu.Unlock()
	}
	if res.StatusCode != http.StatusOK {
		return res.StatusCode, nil
	}
	return res.StatusCode, json.NewDecoder(res.Body).Decode(into)
}
