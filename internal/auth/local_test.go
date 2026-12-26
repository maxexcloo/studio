package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestThisComputer(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		remote    string
		host      string
		publicURL string
		header    string
		want      bool
	}{
		{"ipv4 loopback with port", "127.0.0.1:51234", "localhost:8080", "", "", true},
		{"ipv6 loopback with port", "[::1]:51234", "[::1]:8080", "", "", true},
		{"ipv6 loopback port 80", "[::1]:51234", "[::1]", "", "", true},
		{"public host on ipv6 loopback", "[::1]:51234", "studio.example", "http://studio.example", "", true},
		{"rebound host rejected", "127.0.0.1:51234", "evil.example", "http://studio.example", "", false},
		{"remote peer rejected", "192.0.2.10:51234", "localhost:8080", "", "", false},
		{"proxy header rejected", "127.0.0.1:51234", "localhost:8080", "", "X-Forwarded-For", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://"+tc.host+"/", nil)
			req.RemoteAddr = tc.remote
			req.Host = tc.host
			if tc.header != "" {
				req.Header.Set(tc.header, "127.0.0.1")
			}
			if got := ThisComputer(req, tc.publicURL); got != tc.want {
				t.Errorf("ThisComputer(%s, host=%q) = %v, want %v", tc.remote, tc.host, got, tc.want)
			}
		})
	}
}
