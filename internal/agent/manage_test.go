package agent

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const fleetFixture = `# The fleet.
server:
  port: 8000
models:
  # A chat model.
  chat-model:
    model: /models/chat.rad
    aliases: ["chat/chat-model"]
    tp: 2
  image-model: &image
    model: /models/image.rad
    variants: {fast: {tp: 2, model: /models/image.rad}}
  image-model-cpu:
    <<: *image
    tp: 1
  image-pool:
    pool: ["image-model", "image-model-cpu"]
`

func TestRenameChecksumAndMetadata(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	d := finished(t, f, Request{URL: f.civitai.URL + "/file", Directory: "loras", Name: "style.safetensors",
		Metadata: json.RawMessage(`{"model_name":"Ink","studio":{"family":"flux"}}`)})
	if d.State != Done {
		t.Fatalf("download: %+v", d)
	}
	merged, err := f.client.PatchLoRAMetadata(t.Context(), "style.safetensors", map[string]any{"civitai": map[string]any{"trainedWords": []string{"ink"}}, "studio": map[string]any{"family": nil}})
	if err != nil || merged["model_name"] != "Ink" || merged["studio"].(map[string]any)["family"] != nil || merged["civitai"] == nil {
		t.Fatalf("merge kept other keys and removed nulls: %v %v", merged, err)
	}
	moved, err := f.client.Rename(t.Context(), "loras", "", "style.safetensors", "flux/ink.safetensors")
	if err != nil || moved.Name != "flux/ink.safetensors" || !strings.Contains(string(moved.Metadata), "ink") {
		t.Fatalf("rename: %+v %v", moved, err)
	}
	if _, err := os.Stat(filepath.Join(f.loras, "style.metadata.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the metadata stayed behind")
	}
	sum, err := f.client.Checksum(t.Context(), "loras", "", "flux/ink.safetensors")
	if err != nil || sum != checksum(content) {
		t.Fatalf("checksum %q %v", sum, err)
	}
	listing, err := f.client.List(t.Context())
	if err != nil || len(listing.Files) != 1 || len(listing.Disks) != 1 || len(listing.Disks[0].Directories) != 2 || listing.Disks[0].Total == 0 {
		t.Fatalf("listing: %+v %v", listing, err)
	}
	if err := f.client.Remove(t.Context(), "loras", "", "flux/ink.safetensors"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(f.loras, "flux", "ink.metadata.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("removing a LoRA left its metadata")
	}
}

func TestUpload(t *testing.T) {
	f := newFixture(t, 64, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	file, err := f.client.Upload(t.Context(), "loras", "", "flux/ink.safetensors", strings.NewReader(content))
	if err != nil || file.Size != int64(len(content)) {
		t.Fatalf("upload: %+v %v", file, err)
	}
	if raw, _ := os.ReadFile(filepath.Join(f.loras, "flux", "ink.safetensors")); string(raw) != content {
		t.Fatalf("uploaded %q", raw)
	}
	large := strings.Repeat("x", 65)
	var refusal *Error
	for name, c := range map[string]struct {
		directory, name string
		body            io.Reader
		status          int
	}{
		"existing": {"loras", "flux/ink.safetensors", strings.NewReader(content), 409},
		"bad name": {"models", "nested/model.rad", strings.NewReader(content), 400},
		"stated":   {"models", "large.rad", strings.NewReader(large), 413},
		"streamed": {"models", "large.rad", io.MultiReader(strings.NewReader(large)), 413},
	} {
		if _, err := f.client.Upload(t.Context(), c.directory, "", c.name, c.body); !errors.As(err, &refusal) || refusal.Status != c.status {
			t.Errorf("%s: want HTTP %d, got %v", name, c.status, err)
		}
	}
	if _, err := os.Stat(filepath.Join(f.models, "large.rad")); !errors.Is(err, os.ErrNotExist) {
		t.Error("an over-limit upload landed")
	}
	noTemps(t, f.loras, f.models)
}

func TestFleetEdits(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	path := filepath.Join(f.models, "radiance.yaml")
	if err := os.WriteFile(filepath.Join(f.models, "new.rad"), []byte("weights"), 0o644); err != nil {
		t.Fatal(err)
	}
	fleet, err := f.client.Fleet(t.Context())
	if err != nil || len(fleet.Models) != 4 || fleet.Models[0].TP != 2 {
		t.Fatalf("fleet: %+v %v", fleet, err)
	}
	var refusal *Error
	if _, err := f.client.SetFleetModel(t.Context(), "stale", FleetModel{Name: "chat-model"}); !errors.As(err, &refusal) || refusal.Status != 412 {
		t.Fatalf("wrote over a changed file: %v", err)
	}
	for _, m := range []FleetModel{
		{Name: "chat-model", TP: 1},
		{Name: "chat-model", Model: f.models + "/new.rad"},
		{Name: "image-pool", Pool: []string{"image-model"}},
		{Name: "missing", Model: f.models + "/absent.rad"},
		{Name: "outside", Model: "/etc/passwd"},
	} {
		if _, err := f.client.SetFleetModel(t.Context(), fleet.Version, m); !errors.As(err, &refusal) || refusal.Status != 400 {
			t.Errorf("%+v: expected a refusal, got %v", m, err)
		}
	}
	// Editing a pool entry while echoing its unchanged pool succeeds.
	fleet, err = f.client.SetFleetModel(t.Context(), fleet.Version, FleetModel{Name: "image-pool", Pool: []string{"image-model", "image-model-cpu"}, Aliases: []string{"img"}})
	if err != nil {
		t.Fatalf("edit pool entry with unchanged pool: %v", err)
	}

	pin := true
	if text, err := f.client.PreviewRemoveFleetModel(t.Context(), fleet.Version, "image-model-cpu"); err != nil || strings.Contains(text, "  image-model-cpu:") {
		t.Fatalf("preview: %q %v", text, err)
	}
	fleet, err = f.client.SetFleetModel(t.Context(), fleet.Version, FleetModel{Name: "chat-model", Pin: &pin,
		Aliases: []string{"chat/chat-model", "chat"}, Metadata: map[string]any{"family": "qwen"}})
	if err != nil {
		t.Fatal(err)
	}
	fleet, err = f.client.SetFleetModel(t.Context(), fleet.Version, FleetModel{Name: "a-model", Model: f.models + "/new.rad", TP: 1})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	text := string(raw)
	for _, want := range []string{"# The fleet.", "# A chat model.", "aliases: [chat/chat-model, chat]", "variants: {fast: {tp: 2, model: /models/image.rad}}", "    <<: *image\n",
		"family: qwen", "pin: true", "  a-model:\n    model: " + f.models + "/new.rad\n    tp: 1\n  # A chat model."} {
		if !strings.Contains(text, want) {
			t.Errorf("fleet file lacks %q:\n%s", want, text)
		}
	}

	// Radiance refusing the edit puts the previous text back.
	if err := f.client.RestoreFleet(t.Context(), fleet.Version); err != nil {
		t.Fatal(err)
	}
	if fleet, err = f.client.Fleet(t.Context()); err != nil || len(fleet.Models) != 4 {
		t.Fatalf("restored: %+v %v", fleet, err)
	}
	if fleet, err = f.client.RemoveFleetModel(t.Context(), fleet.Version, "chat-model"); err != nil || len(fleet.Models) != 3 {
		t.Fatalf("remove: %+v %v", fleet, err)
	}
	noTemps(t, f.models)
}

// A moved model file takes its fleet entries with it, by its path or by its path under the
// directory, an entry merging another's included; other entries stay as they are.
func TestRenameRepointsFleet(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	for _, name := range []string{"image.rad", "new.rad"} {
		if err := os.WriteFile(filepath.Join(f.models, name), []byte("weights"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	fleet, err := f.client.Fleet(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.client.SetFleetModel(t.Context(), fleet.Version, FleetModel{Name: "a-model", Model: f.models + "/new.rad", TP: 1}); err != nil {
		t.Fatal(err)
	}
	for from, to := range map[string]string{"image.rad": "image-v2.rad", "new.rad": "renamed.rad"} {
		if _, err := f.client.Rename(t.Context(), "models", "", from, to); err != nil {
			t.Fatal(err)
		}
	}
	fleet, err = f.client.Fleet(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"a-model": f.models + "/renamed.rad", "chat-model": "/models/chat.rad", "image-model": "/models/image-v2.rad", "image-model-cpu": "/models/image-v2.rad", "image-pool": ""}
	for _, m := range fleet.Models {
		if m.Model != want[m.Name] {
			t.Errorf("%s: model %q, want %q", m.Name, m.Model, want[m.Name])
		}
		if m.Name == "image-model" && m.Variants["fast"]["model"] != "/models/image-v2.rad" {
			t.Errorf("variant model not repointed: %+v", m.Variants)
		}
	}
	raw, _ := os.ReadFile(filepath.Join(f.models, "radiance.yaml"))
	if !strings.Contains(string(raw), "# A chat model.") {
		t.Errorf("the fleet file lost its comments:\n%s", raw)
	}
}

func TestFleetConfig(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	path := filepath.Join(f.models, "radiance.yaml")

	cfg, err := f.client.FleetConfig(t.Context())
	if err != nil || cfg.Text != fleetFixture || cfg.Version == "" {
		t.Fatalf("config: %+v %v", cfg, err)
	}
	var refusal *Error
	if _, err := f.client.SaveFleetConfig(t.Context(), "", fleetFixture); !errors.As(err, &refusal) || refusal.Status != 428 {
		t.Fatalf("missing If-Match: want 428, got %v", err)
	}
	if _, err := f.client.SaveFleetConfig(t.Context(), "stale", fleetFixture); !errors.As(err, &refusal) || refusal.Status != 412 {
		t.Fatalf("stale If-Match: want 412, got %v", err)
	}
	for name, bad := range map[string]string{
		"invalid yaml": "models:\n  bad: [unterminated\n",
		"sequence":     "- one\n- two\n",
		"empty":        "",
	} {
		if _, err := f.client.SaveFleetConfig(t.Context(), cfg.Version, bad); !errors.As(err, &refusal) || refusal.Status != 400 {
			t.Errorf("%s: want 400, got %v", name, err)
		}
	}

	updated := fleetFixture + "  extra-model:\n    model: /models/extra.rad\n"
	if err := f.client.CheckFleetConfig(t.Context(), cfg.Version, updated); err != nil {
		t.Fatalf("checkOnly failed: %v", err)
	}
	if raw, _ := os.ReadFile(path); string(raw) != fleetFixture {
		t.Fatalf("checkOnly modified disk:\n%s", raw)
	}
	saved, err := f.client.SaveFleetConfig(t.Context(), cfg.Version, updated)
	if err != nil || saved.Text != updated || saved.Version == cfg.Version {
		t.Fatalf("save: %+v %v", saved, err)
	}
	if raw, _ := os.ReadFile(path); string(raw) != updated {
		t.Fatalf("saved file mismatch:\n%s", raw)
	}
	if err := f.client.RestoreFleet(t.Context(), saved.Version); err != nil {
		t.Fatalf("restore: %v", err)
	}
	if raw, _ := os.ReadFile(path); string(raw) != fleetFixture {
		t.Fatalf("restored file mismatch:\n%s", raw)
	}
	noTemps(t, f.models)
}

func TestStartInProcess(t *testing.T) {
	client, err := Start(t.Context(), Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {t.TempDir()}}, MaxBytes: MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.List(t.Context()); err != nil {
		t.Fatal(err)
	}
	var refusal *Error
	if _, err := client.FleetConfig(t.Context()); !errors.As(err, &refusal) || refusal.Status != 404 {
		t.Fatalf("without Fleet: want 404, got %v", err)
	}
}
