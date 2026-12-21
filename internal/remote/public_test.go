package remote

import (
	"net/netip"
	"testing"
)

func TestPublicAddress(t *testing.T) {
	for address, public := range map[string]bool{
		"127.0.0.1":        false,
		"::1":              false,
		"10.1.2.3":         false,
		"169.254.169.254":  false,
		"100.64.0.1":       false,
		"fd00::1":          false,
		"::ffff:127.0.0.1": false,
		"64:ff9b::7f00:1":  false,
		"8.8.8.8":          true,
		"2606:4700::1111":  true,
	} {
		if got := publicAddress(netip.MustParseAddr(address)); got != public {
			t.Errorf("publicAddress(%s) = %v, want %v", address, got, public)
		}
	}
}

func TestPublicMediaClientRefusesLocalHosts(t *testing.T) {
	if _, err := PublicMediaClient().Get("http://localhost/"); err == nil {
		t.Fatal("fetched a loopback host")
	}
}
