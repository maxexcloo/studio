package loras

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/plugin"
)

func TestTheListingIsKeptUntilFilesChange(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"files":[{"directory":"loras","name":"%d.safetensors"}]}`, asked.Add(1))
	}))
	defer upstream.Close()
	s := New(core.New(plugin.Services{Agent: agent.NewClient(upstream.URL, "")}), nil)
	read := func(want string) {
		t.Helper()
		listing, err := s.installedFiles(t.Context())
		if err != nil || len(listing.Files) != 1 || listing.Files[0].Name != want {
			t.Fatalf("got %+v %v, want %s", listing.Files, err, want)
		}
	}
	read("1.safetensors")
	read("1.safetensors")
	s.Agent.FilesChanged()
	read("2.safetensors")
	read("2.safetensors")
	s.installed.until = time.Now()
	read("3.safetensors")
}
