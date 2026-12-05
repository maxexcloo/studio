package remote

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"time"
)

var deniedNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("2002::/16"),
}

func publicAddress(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, denied := range deniedNetworks {
		if denied.Contains(ip) {
			return false
		}
	}
	return true
}

func ImportURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
		u.Port() != "" || u.Fragment != "" || len(raw) > 4096 {
		return nil, errors.New("provide a public HTTP or HTTPS media URL")
	}
	return u, nil
}

// PublicMediaClient dials only a checked IP, including after redirects.
var PublicMediaClient = publicMediaClient()

func publicMediaClient() *http.Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	t.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return nil, err
		}
		dial := net.Dialer{Timeout: 5 * time.Second}
		for _, ip := range addresses {
			if !publicAddress(ip) {
				continue
			}
			conn, err := dial.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
		}
		return nil, errors.New("media host is unavailable or outside the public network")
	}
	return &http.Client{Transport: t, Timeout: 30 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 4 {
			return errors.New("media URL redirected too many times")
		}
		_, err := ImportURL(req.URL.String())
		return err
	}}
}
