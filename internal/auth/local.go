package auth

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// proxyHeaders are headers a proxy adds; any of them means the socket's address isn't the client's.
var proxyHeaders = []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-Ip", "Via",
	"Cf-Connecting-Ip", "True-Client-Ip", "Fastly-Client-Ip", "X-Client-Ip", "X-Cluster-Client-Ip"}

// ThisComputer reports whether r comes from the machine Studio runs on, with nothing in between,
// and names it as localhost, a loopback address or Studio's public host, so a page on another
// site that rebinds its name to this machine is refused.
func ThisComputer(r *http.Request, publicURL string) bool {
	for _, header := range proxyHeaders {
		if r.Header.Get(header) != "" {
			return false
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
		return false
	}
	name := r.Host
	if h, _, err := net.SplitHostPort(name); err == nil {
		name = h
	} else if strings.HasPrefix(name, "[") && strings.HasSuffix(name, "]") {
		name = name[1 : len(name)-1]
	}
	name = strings.TrimSuffix(strings.ToLower(name), ".")
	if name == "localhost" || strings.HasSuffix(name, ".localhost") {
		return true
	}
	if ip := net.ParseIP(name); ip != nil && ip.IsLoopback() {
		return true
	}
	public, err := url.Parse(publicURL)
	return err == nil && public.Hostname() != "" && strings.EqualFold(public.Hostname(), name)
}

// SingleUser reports whether Studio runs for one person on this computer, with no sign-in.
func (s *Service) SingleUser() bool { return s.local }

// Mode is how people sign in: single-user, local or oidc.
func (s *Service) Mode() string { return s.mode }

// Passwords reports whether single sign-on also takes an administrator's password.
func (s *Service) Passwords() bool { return s.passwords }
