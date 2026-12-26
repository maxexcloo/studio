package radiance

import (
	"context"
	"errors"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"
)

// Proxy returns an HTTP handler that reverse-proxies requests below prefix to this Radiance
// server, stripping Studio cookies and browser origin headers and injecting the configured Bearer
// API key server-side.
func (c *Client) Proxy(prefix string) http.Handler {
	if c == nil || c.url == "" {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "Radiance is not configured", http.StatusServiceUnavailable)
		})
	}
	target, err := url.Parse(c.url)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "Radiance address is invalid", http.StatusServiceUnavailable)
		})
	}
	basePrefix := strings.TrimRight(prefix, "/")
	basePath := strings.TrimRight(target.Path, "/")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 30 * time.Second

	return &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			sub := strings.TrimPrefix(pr.In.URL.Path, basePrefix)
			if sub == "" || sub[0] != '/' {
				sub = "/" + sub
			}
			clean := path.Clean(sub)
			if strings.HasSuffix(sub, "/") && clean != "/" {
				clean += "/"
			}
			pr.SetURL(target)
			pr.Out.URL.Path = basePath + clean
			pr.Out.URL.RawPath = ""
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("Origin")
			pr.Out.Header.Del("Referer")
			pr.Out.Header.Del("Authorization")
			pr.Out.Header.Del("Proxy-Authorization")
			pr.Out.Header.Del("Forwarded")
			pr.Out.Header.Del("X-Real-Ip")
			pr.Out.Header.Del("X-Forwarded-For")
			pr.Out.Header.Del("X-Forwarded-Host")
			pr.Out.Header.Del("X-Forwarded-Proto")
			if c.key != "" {
				pr.Out.Header.Set("Authorization", "Bearer "+c.key)
			}
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del("Set-Cookie")
			res.Header.Del("WWW-Authenticate")
			res.Header.Set("Cache-Control", "no-store")
			if loc := res.Header.Get("Location"); loc != "" {
				res.Header.Set("Location", rewriteProxyLocation(loc, target, basePrefix, basePath))
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":"Radiance did not answer"}`))
		},
	}
}

func rewriteProxyLocation(loc string, target *url.URL, basePrefix, basePath string) string {
	if loc == "" || basePrefix == "" {
		return loc
	}
	var rest string
	if strings.HasPrefix(loc, "/") && !strings.HasPrefix(loc, "//") {
		rest = loc
	} else {
		u, err := url.Parse(loc)
		if err != nil || !strings.EqualFold(u.Scheme, target.Scheme) || !strings.EqualFold(u.Host, target.Host) {
			return loc
		}
		rest = u.EscapedPath()
		if rest == "" {
			rest = "/"
		}
		if u.RawQuery != "" {
			rest += "?" + u.RawQuery
		}
		if u.Fragment != "" {
			rest += "#" + u.Fragment
		}
	}
	if basePath != "" {
		if rest == basePath || strings.HasPrefix(rest, basePath+"/") || strings.HasPrefix(rest, basePath+"?") || strings.HasPrefix(rest, basePath+"#") {
			rest = strings.TrimPrefix(rest, basePath)
			if rest == "" || rest[0] != '/' {
				rest = "/" + rest
			}
		}
	}
	if strings.HasPrefix(rest, basePrefix+"/") || rest == basePrefix {
		return rest
	}
	return basePrefix + rest
}
