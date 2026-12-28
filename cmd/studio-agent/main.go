// Command studio-agent manages Radiance's model and LoRA files and its fleet file for Studio. It
// runs beside Radiance and answers only Studio.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/updater"
)

// version is set at build time, as "YYYY.M.D.RUN (short SHA)", with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if err := run(); err != nil {
		slog.Error("studio-agent", "error", err)
		os.Exit(1)
	}
}

func run() error {
	exePath, _ := updater.ExecutablePath()
	updater.CleanupOld(exePath)
	if len(os.Args) == 2 && os.Args[1] == "version" {
		fmt.Println(version)
		return nil
	}
	if len(os.Args) >= 2 && os.Args[1] == "update" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		return updater.Command(ctx, "studio-agent", "studio-agent", version, exePath, os.Args[2:])
	}
	flags := flag.NewFlagSet("studio-agent", flag.ContinueOnError)
	listen := flags.String("listen", "", "address to serve on, such as :8790")
	loras := flags.String("lora-dir", "", "folder LoRAs download into (Radiance's lora-dir)")
	var models []string
	flags.Func("model-dir", "folder models download into; repeat it for more disks, the default one first", func(dir string) error {
		models = append(models, dir)
		return nil
	})
	fleet := flags.String("radiance-config", "", "Radiance's fleet file, which Studio may then edit, optional")
	maxBytes := flags.Int64("max-bytes", agent.MaxBytes, "largest file to download")
	keyEnv := flags.String("key-env", "", "environment variable holding the key Studio sends")
	hfEnv := flags.String("hf-token-env", "", "environment variable holding a Hugging Face token, optional")
	civitaiEnv := flags.String("civitai-token-env", "", "environment variable holding a Civitai API token, optional")
	if err := flags.Parse(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	for name, value := range map[string]string{"--listen": *listen, "--lora-dir": *loras, "--model-dir": strings.Join(models, ""), "--key-env": *keyEnv} {
		if value == "" {
			return fmt.Errorf("%s is required", name)
		}
	}
	if *maxBytes < 1 || flags.NArg() > 0 {
		return errors.New("usage: studio-agent [--listen <address> --lora-dir <dir> --model-dir <dir> [--model-dir <dir>]... --key-env <name> [--radiance-config <file>] [--max-bytes <n>] [--hf-token-env <name>] [--civitai-token-env <name>] | update [--check] [--force] | version]")
	}
	key, err := secret(*keyEnv)
	if err != nil {
		return err
	}
	hf, err := secret(*hfEnv)
	if err != nil {
		return err
	}
	civitai, err := secret(*civitaiEnv)
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	downloads, cancel := context.WithCancel(context.Background())
	defer cancel()
	server, err := agent.New(downloads, agent.Config{
		Key:         key,
		Directories: map[string][]string{"loras": {*loras}, "models": models},
		Fleet:       *fleet,
		MaxBytes:    *maxBytes,
		Sources:     agent.Sources(civitai, hf),
	})
	if err != nil {
		return err
	}
	httpServer := &http.Server{Addr: *listen, Handler: server.Handler(), ReadHeaderTimeout: 10 * time.Second}
	failed := make(chan error, 1)
	go func() { failed <- httpServer.ListenAndServe() }()
	slog.Info("studio-agent listening", "address", *listen)
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	// Downloads stop first so open progress streams end with their final state.
	cancel()
	server.Wait()
	shutdown, done := context.WithTimeout(context.Background(), 5*time.Second)
	defer done()
	return httpServer.Shutdown(shutdown)
}

// secret reads the variable a flag names; an unnamed optional one is empty.
func secret(name string) (string, error) {
	if name == "" {
		return "", nil
	}
	if value := os.Getenv(name); value != "" {
		return value, nil
	}
	return "", fmt.Errorf("%s is required", name)
}
