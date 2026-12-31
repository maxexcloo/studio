package agent

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

// newDisks serves an agent with two models folders whose fleet file names model.rad in the first.
func newDisks(t *testing.T) (f fixture, slow, fleet string) {
	t.Helper()
	f, slow = fixture{loras: t.TempDir(), models: t.TempDir()}, t.TempDir()
	fleet = filepath.Join(t.TempDir(), "radiance.yaml")
	for path, text := range map[string]string{
		filepath.Join(f.models, "model.rad"): content,
		filepath.Join(f.models, "other.rad"): "other weights",
		fleet: "# The fleet.\nmodels:\n  chat: # Kept.\n    model: " + f.models + "/model.rad\n    variants: {fast: {model: " + f.models + "/model.rad}}\n" +
			"  other:\n    model: " + f.models + "/other.rad\n",
	} {
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	server, err := New(ctx, Config{Key: "fixture-key", Directories: map[string][]string{"loras": {f.loras}, "models": {f.models, slow}}, Fleet: fleet})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(server.Handler())
	t.Cleanup(func() { cancel(); server.Wait(); api.Close(); server.close() })
	f.client, f.server = NewClient(api.URL, "fixture-key"), server
	return f, slow, fleet
}

// copied starts a move and waits until its copy is in place.
func copied(t *testing.T, f fixture, m Move) Download {
	t.Helper()
	d, err := f.client.Move(t.Context(), m)
	if err != nil {
		t.Fatal(err)
	}
	ctx, done := context.WithTimeout(t.Context(), 5*time.Second)
	defer done()
	_ = f.client.Follow(ctx, d.ID, func(state Download) {
		if d = state; d.State == Copied {
			done()
		}
	})
	if d.State != Copied {
		t.Fatalf("the copy did not land: %+v", d)
	}
	return d
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func refused(t *testing.T, what string, err error, status int) {
	t.Helper()
	var refusal *Error
	if !errors.As(err, &refusal) || refusal.Status != status {
		t.Errorf("%s: want HTTP %d, got %v", what, status, err)
	}
}

func TestModelFolders(t *testing.T) {
	f, slow, _ := newDisks(t)
	source := httptest.NewServer(civitaiFiles(t, content))
	defer source.Close()
	f.server.cfg.Sources = []Source{{Origin: source.URL, Token: "civitai-token"}}
	for name, dir := range map[string]string{"first.rad": "", "second.rad": slow} {
		d := finished(t, f, Request{URL: source.URL + "/file", Directory: "models", ModelDir: dir, Name: name})
		if d.State != Done {
			t.Fatalf("download: %+v", d)
		}
	}
	listing, err := f.client.List(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	where := map[string]string{}
	for _, file := range listing.Files {
		where[file.Name] = file.ModelDir
		if file.Path != filepath.Join(file.ModelDir, file.Name) {
			t.Errorf("%s is at %s in %s", file.Name, file.Path, file.ModelDir)
		}
	}
	if where["first.rad"] != f.models || where["second.rad"] != slow || !slices.Equal(listing.ModelDirs, []string{f.models, slow}) {
		t.Fatalf("listing: %+v", listing)
	}
	// Both test folders are on one disk, which is reported once with each of them.
	if len(listing.Disks) != 1 || !slices.Equal(listing.Disks[0].Directories, []string{"loras", "models"}) || !slices.Equal(listing.Disks[0].ModelDirs, listing.ModelDirs) {
		t.Fatalf("disks: %+v", listing.Disks)
	}
	folders, err := f.client.Folders(t.Context())
	if err != nil || folders["model-dir"] != f.models || folders["extra-model-dirs"] != slow {
		t.Fatalf("folders: %v %v", folders, err)
	}

	// A name is one model's, whichever folder it is in, and nothing reaches outside the folders.
	_, err = f.client.Upload(t.Context(), "models", slow, "model.rad", strings.NewReader(content))
	refused(t, "a name in another folder", err, 409)
	_, err = f.client.Upload(t.Context(), "models", "/etc", "new.rad", strings.NewReader(content))
	refused(t, "a folder that isn't configured", err, 400)
	_, err = f.client.Upload(t.Context(), "models", slow+"/..", "new.rad", strings.NewReader(content))
	refused(t, "a folder above one", err, 400)
	refused(t, "removing from the wrong folder", f.client.Remove(t.Context(), "models", slow, "model.rad"), 404)

	// Copies made by hand must be told apart before one is changed.
	if err := os.WriteFile(filepath.Join(slow, "model.rad"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	refused(t, "removing one of two copies", f.client.Remove(t.Context(), "models", "", "model.rad"), 409)
	if err := f.client.Remove(t.Context(), "models", slow, "model.rad"); err != nil || !exists(filepath.Join(f.models, "model.rad")) {
		t.Fatalf("removing the named copy: %v", err)
	}
}

func TestModelFolderSetTwice(t *testing.T) {
	dir := t.TempDir()
	if _, err := New(t.Context(), Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {dir, dir + "/"}}}); err == nil {
		t.Fatal("one folder was taken as two")
	}
}

func TestMove(t *testing.T) {
	f, slow, fleet := newDisks(t)
	old, moved := filepath.Join(f.models, "model.rad"), filepath.Join(slow, "model.rad")
	at := time.Now().Add(-48 * time.Hour).Truncate(time.Second)
	if err := os.Chtimes(old, at, at); err != nil {
		t.Fatal(err)
	}
	d := copied(t, f, Move{Name: "model.rad", To: slow})
	if d.From != f.models || d.Path != moved || d.SHA256 != checksum(content) || !exists(old) || !exists(moved) {
		t.Fatalf("copied: %+v", d)
	}
	refused(t, "removing a file on the move", f.client.Remove(t.Context(), "models", f.models, "model.rad"), 409)

	current, err := f.client.Fleet(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(fleet)
	text, err := f.client.PreviewMove(t.Context(), current.Version, d.ID)
	if after, _ := os.ReadFile(fleet); err != nil || strings.Count(text, moved) != 2 || string(after) != string(before) {
		t.Fatalf("preview: %v\n%s", err, text)
	}
	if _, err := f.client.RepointMove(t.Context(), current.Version, d.ID); err != nil {
		t.Fatal(err)
	}
	done, err := f.client.FinishMove(t.Context(), d.ID, "")
	if err != nil || done.State != Done || exists(old) {
		t.Fatalf("finished: %+v %v", done, err)
	}
	raw, _ := os.ReadFile(fleet)
	if string(raw) != text || !strings.Contains(text, "# Kept.") || !strings.Contains(text, f.models+"/other.rad") {
		t.Fatalf("fleet file:\n%s", raw)
	}
	info, err := os.Stat(moved)
	if data, _ := os.ReadFile(moved); err != nil || string(data) != content || !info.ModTime().Equal(at) {
		t.Fatalf("moved file: %q %v", data, err)
	}
	noTemps(t, f.models, slow)
}

// Until Radiance takes the new path the old file stays, and a file the fleet file names is never removed.
func TestMoveKeepsWhatRadianceLoads(t *testing.T) {
	f, slow, _ := newDisks(t)
	old, moved := filepath.Join(f.models, "model.rad"), filepath.Join(slow, "model.rad")
	move := Move{Name: "model.rad", To: slow}

	d, err := f.client.FinishMove(t.Context(), copied(t, f, move).ID, "Radiance refused")
	if err != nil || d.State != Failed || d.Error != "Radiance refused" || !exists(old) || exists(moved) {
		t.Fatalf("refused: %+v %v", d, err)
	}
	if d, err = f.client.Cancel(t.Context(), copied(t, f, move).ID); err != nil || d.State != Cancelled || !exists(old) || exists(moved) {
		t.Fatalf("stopped: %+v %v", d, err)
	}
	// The entry still names the old file, so finishing removes neither.
	if d, err = f.client.FinishMove(t.Context(), copied(t, f, move).ID, ""); err != nil || d.State != Failed || !exists(old) || !exists(moved) {
		t.Fatalf("finished too soon: %+v %v", d, err)
	}
	_, err = f.client.Move(t.Context(), move)
	refused(t, "moving onto a file", err, 409)
	if err := os.Remove(moved); err != nil {
		t.Fatal(err)
	}

	// Once the entry names the copy, stopping can't remove it.
	d = copied(t, f, move)
	current, err := f.client.Fleet(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.client.RepointMove(t.Context(), current.Version, d.ID); err != nil {
		t.Fatal(err)
	}
	if d, err = f.client.Cancel(t.Context(), d.ID); err != nil || d.State != Failed || !exists(moved) {
		t.Fatalf("stopped after the entry moved: %+v %v", d, err)
	}
	noTemps(t, f.models, slow)
}

// Windows ignores a path's case, so an entry and a request may each write it their own way.
func TestPathsInAnotherCaseAreOneOnWindows(t *testing.T) {
	windows := runtime.GOOS == "windows"
	if got := samePath("/Models/a.rad", "/models/A.rad"); got != windows {
		t.Errorf("paths in another case are the same: %v", got)
	}
	if got := endsIn("/models/sub/A.rad", "Sub/a.rad"); got != windows {
		t.Errorf("a file in another case is found by its last part: %v", got)
	}
	for p, want := range map[string]bool{"/models/a.rad": true, "/models/ba.rad": false, "a.rad": false} {
		if endsIn(p, "a.rad") != want {
			t.Errorf("%s ends in a.rad: %v", p, !want)
		}
	}
	if !windows {
		return
	}
	f, slow, fleet := newDisks(t)
	upper := strings.ToUpper(filepath.Join(f.models, "model.rad"))
	if err := os.WriteFile(fleet, []byte("models:\n  chat:\n    model: "+upper+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	move := Move{Name: "model.rad", From: strings.ToUpper(f.models), To: strings.ToUpper(slow)}
	// The entry still names the old file, so finishing removes neither.
	if d, err := f.client.FinishMove(t.Context(), copied(t, f, move).ID, ""); err != nil || d.State != Failed || !exists(upper) {
		t.Fatalf("finished before the entry moved: %+v %v", d, err)
	}
	if err := os.Remove(filepath.Join(slow, "model.rad")); err != nil {
		t.Fatal(err)
	}
	d := copied(t, f, move)
	current, err := f.client.Fleet(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.client.RepointMove(t.Context(), current.Version, d.ID); err != nil {
		t.Fatal(err)
	}
	if raw, _ := os.ReadFile(fleet); !strings.Contains(string(raw), filepath.Join(slow, "model.rad")) {
		t.Fatalf("the entry didn't follow its file:\n%s", raw)
	}
	if d, err := f.client.FinishMove(t.Context(), d.ID, ""); err != nil || d.State != Done || exists(upper) {
		t.Fatalf("finished: %+v %v", d, err)
	}
}

func TestMoveRefusals(t *testing.T) {
	f, slow, fleet := newDisks(t)
	if err := os.Symlink("/etc/passwd", filepath.Join(f.models, "link.rad")); err != nil {
		t.Fatal(err)
	}
	for what, c := range map[string]struct {
		move   Move
		status int
	}{
		"outside by name":   {Move{Name: "../model.rad", To: slow}, 400},
		"another folder":    {Move{Name: "model.rad", To: "/etc"}, 400},
		"no such file":      {Move{Name: "absent.rad", To: slow}, 404},
		"a link":            {Move{Name: "link.rad", To: slow}, 400},
		"where it is":       {Move{Name: "model.rad", To: f.models}, 409},
		"not in the folder": {Move{Name: "model.rad", From: slow, To: slow}, 404},
	} {
		_, err := f.client.Move(t.Context(), c.move)
		refused(t, what, err, c.status)
	}
	// Radiance sees the folder at another path, so the new one can't be told.
	if err := os.WriteFile(fleet, []byte("models:\n  chat:\n    model: /elsewhere/model.rad\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := f.client.Move(t.Context(), Move{Name: "model.rad", To: slow})
	refused(t, "a path the agent doesn't know", err, 409)
}

// An entry is found by its path however that is written, and names the file by the rest of it once renamed.
func TestRenameFollowsAPathAsItIsWritten(t *testing.T) {
	f, _, fleet := newDisks(t)
	if err := os.Mkdir(filepath.Join(f.models, ".hf"), 0o755); err != nil {
		t.Fatal(err)
	}
	for written, to := range map[string]string{filepath.Join(f.models, ".hf", "model.rad"): "own.rad", f.models + "/.hf/model.rad": "slashed.rad", "/elsewhere/.hf/model.rad": "elsewhere.rad"} {
		if err := os.WriteFile(filepath.Join(f.models, ".hf", "model.rad"), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(fleet, []byte("models:\n  chat:\n    model: "+written+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := f.client.Rename(t.Context(), "models", "", ".hf/model.rad", to); err != nil {
			t.Fatal(err)
		}
		current, err := f.client.Fleet(t.Context())
		if want := strings.TrimSuffix(filepath.ToSlash(written), ".hf/model.rad") + to; err != nil || filepath.ToSlash(current.Models[0].Model) != want {
			t.Errorf("%s became %+v, want %s: %v", written, current.Models, want, err)
		}
	}
}

// A rename repoints the entry of the file renamed, not of a file of the same name on another disk.
func TestRenameLeavesOtherFolders(t *testing.T) {
	f, slow, _ := newDisks(t)
	if err := os.WriteFile(filepath.Join(slow, "model.rad"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := f.client.Rename(t.Context(), "models", slow, "model.rad", "copy.rad"); err != nil {
		t.Fatal(err)
	}
	current, err := f.client.Fleet(t.Context())
	if err != nil || current.Models[0].Model != f.models+"/model.rad" {
		t.Fatalf("fleet: %+v %v", current, err)
	}
}
