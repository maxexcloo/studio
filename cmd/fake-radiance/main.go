// Command fake-radiance serves deterministic Radiance fixtures for local development.
package main

import (
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func main() {
	address := flag.String("listen", "127.0.0.1:8090", "HTTP address for the local fixture server")
	flag.Parse()

	listener, err := net.Listen("tcp", *address)
	if err != nil {
		slog.Error("Radiance fixture", "error", err)
		os.Exit(1)
	}
	fmt.Printf("http://%s\n", listener.Addr())
	server := &http.Server{
		Handler:           radiancefake.New(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		slog.Error("Radiance fixture", "error", err)
		os.Exit(1)
	}
}
