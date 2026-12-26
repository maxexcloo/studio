package radiance

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
)

// Reach says in plain words, for an administrator, why Radiance can't be used at this client's
// address, or returns nil once it lists its models there.
func (c *Client) Reach(ctx context.Context) error {
	_, err := c.Probe(ctx)
	return err
}

// Probe checks whether Radiance answers at this client's address and returns how many models it
// lists, or a plain-English error for administrators.
func (c *Client) Probe(ctx context.Context) (int, error) {
	at, err := url.Parse(c.url)
	if err != nil || (at.Scheme != "http" && at.Scheme != "https") || at.Host == "" {
		return 0, errors.New("Give the whole address, such as http://localhost:8000.")
	}
	var list struct{ Data *[]struct{} }
	if err = c.json(ctx, http.MethodGet, "/v1/models", nil, &list); err == nil && list.Data != nil {
		return len(*list.Data), nil
	}
	response, answered := errors.AsType[*HTTPError](err)
	name, unknown := errors.AsType[*net.DNSError](err)
	network, failed := errors.AsType[net.Error](err)
	switch {
	case answered && (response.Status == http.StatusUnauthorized || response.Status == http.StatusForbidden):
		// It answers, and may well take the key it wasn't sent.
		if c.withheld {
			return 0, nil
		}
		if c.key != "" {
			return 0, errors.New("Radiance refused Studio's key. Check the environment variable holding it.")
		}
		return 0, fmt.Errorf("Radiance asks for a key. Put it in the environment variable %s and restart Studio.", cmp.Or(c.keyEnv, "STUDIO_RADIANCE_API_KEY"))
	case answered && response.Status >= http.StatusInternalServerError:
		return 0, fmt.Errorf("%s answers with an error (HTTP %d).", c.url, response.Status)
	case errors.Is(err, context.DeadlineExceeded), failed && network.Timeout():
		return 0, fmt.Errorf("%s didn't answer in time.", c.url)
	case unknown:
		return 0, fmt.Errorf("Studio can't find %s on its network.", name.Name)
	case failed && strings.Contains(err.Error(), "HTTP response to HTTPS client"):
		return 0, errors.New("Radiance doesn't use HTTPS there. Start the address with http://.")
	case failed:
		return 0, fmt.Errorf("Nothing answers at %s. Check that Radiance is running.", c.url)
	}
	return 0, fmt.Errorf("%s answers, but it isn't Radiance.", c.url)
}
