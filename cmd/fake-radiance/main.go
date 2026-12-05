// Command fake-radiance serves deterministic Radiance fixtures for local development.
package main

import (
	"errors"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func main() {
	address := flag.String("listen", "127.0.0.1:8090", "HTTP address for the local fixture server")
	flag.Parse()

	server := &http.Server{
		Addr:              *address,
		Handler:           radiancefake.New(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	slog.Info("Radiance fixture listening", "address", *address)
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		slog.Error("Radiance fixture", "error", err)
		os.Exit(1)
	}
}
