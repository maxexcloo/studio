package agent

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/disk"
)

// Source is a host files may come from, with the token sent only to it.
type Source struct {
	// Origin is the scheme and host a URL must start with, such as https://huggingface.co.
	Origin string
	Token  string
	// HuggingFace marks a source whose LFS responses name each file's SHA-256 in X-Linked-Etag.
	HuggingFace bool
}

type Config struct {
	Key string
	// Directories maps "loras" and "models" to the folders they write into. Models may have several,
	// on different disks; the first takes a file whose request names none.
	Directories map[string][]string
	// Fleet is Radiance's fleet file, which the agent edits; empty leaves it alone.
	Fleet    string
	MaxBytes int64
	// Sources are the hosts with tokens; any other HTTPS link downloads without one.
	Sources []Source
}

// Sources are Civitai and Hugging Face with their tokens, either of which may be empty.
func Sources(civitai, huggingFace string) []Source {
	return []Source{
		{Origin: "https://civitai.com", Token: civitai},
		{Origin: "https://huggingface.co", Token: huggingFace, HuggingFace: true},
	}
}

// What each directory accepts. Models stay at the top level so a part of a directory-shaped
// model is never listed or removed. LoRAs may sit one folder deep and keep to the names Radiance
// discovers under its lora-dir (core/engine_lora.cpp valid_name and discovered_adapters).
var directories = map[string]struct {
	extensions []string
	nested     bool
}{
	"loras":  {[]string{".safetensors"}, true},
	"models": {[]string{".gguf", ".rad", ".safetensors"}, false},
}

// LoRAName reports whether Radiance takes name as a LoRA file's name.
func LoRAName(name string) bool {
	stem := strings.TrimSuffix(name, path.Ext(name))
	if len(stem) > 200 || strings.Contains(stem, "..") || strings.Count(stem, "/") > 1 {
		return false
	}
	for _, c := range stem {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("_-./ ()+,", c)) {
			return false
		}
	}
	return true
}

// MaxBytes is the largest file the agent downloads unless told otherwise.
const MaxBytes = 256 << 30

const (
	running = 2
	// kept bounds how many finished downloads stay listed.
	kept         = 50
	tempSuffix   = ".studio-download"
	uploadSuffix = ".studio-upload"
	// stale is how long a partly downloaded file waits to be resumed.
	stale = 7 * 24 * time.Hour
)

// folder is one folder a directory writes into, opened so no name reaches outside it.
type folder struct {
	path string
	root *os.Root
}

type Server struct {
	cfg      Config
	folders  map[string][]folder
	fleet    *fleet
	ctx      context.Context
	slots    chan struct{}
	workers  sync.WaitGroup
	interval time.Duration
	stall    time.Duration
	// retries are the waits before each further attempt at a dropped download.
	retries []time.Duration

	mu        sync.Mutex
	downloads map[string]*download
}

type download struct {
	Download
	// folder is where the file lands.
	folder folder
	source Source
	// metadata is written beside a LoRA once it lands.
	metadata json.RawMessage
	cancel   context.CancelFunc
	// settled takes Studio's word on a move whose copy is in place: nil to finish it, else why not.
	settled chan error
	// changed is closed and replaced whenever the download changes, waking its watchers.
	changed chan struct{}
}

// New opens the directories and removes upload temp files a previous run left, and download temp
// files too stale to resume. Downloads stop when ctx ends.
func New(ctx context.Context, cfg Config) (*Server, error) {
	if cfg.MaxBytes <= 0 {
		cfg.MaxBytes = MaxBytes
	}
	s := &Server{cfg: cfg, folders: map[string][]folder{}, ctx: ctx, slots: make(chan struct{}, running),
		interval: time.Second, stall: 2 * time.Minute,
		retries: []time.Duration{2 * time.Second, 5 * time.Second, 12 * time.Second}, downloads: map[string]*download{}}
	for name := range directories {
		folders, err := openFolders(cfg.Directories[name])
		s.folders[name] = folders
		if err != nil {
			s.close()
			return nil, fmt.Errorf("%s: %w", name, err)
		}
	}
	if cfg.Fleet != "" {
		f, err := openFleet(cfg.Fleet, s.folders["models"])
		if err != nil {
			s.close()
			return nil, err
		}
		s.fleet = f
	}
	return s, nil
}

// openFolders opens each folder and clears the temp files a previous run left there. With an error it
// gives those it opened, for the caller to close.
func openFolders(paths []string) ([]folder, error) {
	if len(paths) == 0 {
		return nil, errors.New("no folder is set")
	}
	var folders []folder
	var opened []fs.FileInfo
	for _, dir := range paths {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return folders, err
		}
		folders = append(folders, folder{filepath.Clean(dir), root})
		info, err := root.Stat(".")
		if err != nil {
			return folders, err
		}
		if slices.ContainsFunc(opened, func(other fs.FileInfo) bool { return os.SameFile(info, other) }) {
			return folders, fmt.Errorf("%s is set twice", dir)
		}
		if err := clearTemps(root); err != nil {
			return folders, err
		}
		opened = append(opened, info)
	}
	return folders, nil
}

func clearTemps(root *os.Root) error {
	return fs.WalkDir(root.FS(), ".", func(p string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return err
		}
		remove := strings.HasSuffix(p, uploadSuffix)
		if strings.HasSuffix(p, tempSuffix) {
			info, err := entry.Info()
			remove = err != nil || time.Since(info.ModTime()) > stale
		}
		if remove {
			return root.Remove(p)
		}
		return nil
	})
}

// Wait returns once every download has stopped.
func (s *Server) Wait() { s.workers.Wait() }

// close lets go of the folders, which Windows keeps from being removed or renamed while they are open.
func (s *Server) close() {
	for _, folders := range s.folders {
		for _, f := range folders {
			_ = f.root.Close()
		}
	}
	if s.fleet != nil {
		_ = s.fleet.root.Close()
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok\n")) })
	mux.HandleFunc("GET /v1/files", s.list)
	mux.HandleFunc("GET /v1/folders", s.listFolders)
	mux.HandleFunc("DELETE /v1/files/{directory}/{name...}", s.remove)
	mux.HandleFunc("PATCH /v1/files/{directory}/{name...}", s.rename)
	mux.HandleFunc("PUT /v1/files/{directory}/{name...}", s.upload)
	mux.HandleFunc("PATCH /v1/metadata/loras/{name...}", s.patchMetadata)
	mux.HandleFunc("POST /v1/checksums", s.checksum)
	mux.HandleFunc("GET /v1/headers/{directory}/{name...}", s.header)
	mux.HandleFunc("GET /v1/sizing/{directory}/{name...}", s.sizing)
	mux.HandleFunc("GET /v1/fleet", s.getFleet)
	mux.HandleFunc("GET /v1/fleet/config", s.getFleetConfig)
	mux.HandleFunc("PUT /v1/fleet/config", s.putFleetConfig)
	mux.HandleFunc("PUT /v1/fleet/models/{name}", s.putFleetModel)
	mux.HandleFunc("DELETE /v1/fleet/models/{name}", s.deleteFleetModel)
	mux.HandleFunc("POST /v1/fleet/restore", s.restoreFleet)
	mux.HandleFunc("POST /v1/downloads", s.start)
	mux.HandleFunc("POST /v1/moves", s.startMove)
	mux.HandleFunc("PUT /v1/moves/{id}/fleet", s.repointMove)
	mux.HandleFunc("POST /v1/moves/{id}/finish", s.finishMove)
	mux.HandleFunc("GET /v1/downloads/{id}", s.get)
	mux.HandleFunc("GET /v1/downloads/{id}/events", s.events)
	mux.HandleFunc("DELETE /v1/downloads/{id}", s.cancel)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
		if r.URL.Path != "/health" && (s.cfg.Key == "" || !strings.EqualFold(scheme, "Bearer") ||
			subtle.ConstantTimeCompare([]byte(token), []byte(s.cfg.Key)) != 1) {
			problem(w, http.StatusUnauthorized, "Authorization required")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func problem(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}

// decode reads a JSON request, answering 400 to one too long, malformed or with an unknown field.
func decode(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	if decoder.Decode(v) != nil || !errors.Is(decoder.Decode(new(any)), io.EOF) {
		problem(w, http.StatusBadRequest, "Invalid JSON request")
		return false
	}
	return true
}

// checkName reports why a name can't be written in a directory, or nil.
func checkName(directory, name string) error {
	rules, ok := directories[directory]
	switch {
	case !ok:
		return errors.New("choose the loras or models directory")
	case len(name) > 512 || !filepath.IsLocal(name) || path.Clean(name) != name || strings.ContainsAny(name, "\\:\x00"):
		return errors.New("name the file with a plain relative path")
	case !rules.nested && strings.Contains(name, "/"):
		return errors.New("models go at the top of the models directory")
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") || len(part) > 255 {
			return errors.New("file and folder names can't start with a dot or exceed 255 bytes")
		}
	}
	if !slices.Contains(rules.extensions, path.Ext(name)) {
		return errors.New(directory + " accepts " + strings.Join(rules.extensions, ", ") + " files")
	}
	if directory == "loras" && !LoRAName(name) {
		return errors.New("LoRA names use letters, digits, spaces and _-.()+, at most one folder deep")
	}
	return nil
}

// checkListed reports why a file can't be listed or removed, or nil. Beyond checkName, a file may
// sit directly inside a top-level dot directory, where Radiance keeps some of its own models.
func checkListed(directory, name string) error {
	dir, base, ok := strings.Cut(name, "/")
	if !ok || !strings.HasPrefix(dir, ".") || strings.Contains(base, "/") || !filepath.IsLocal(name) ||
		path.Clean(name) != name || len(dir) > 255 || strings.ContainsAny(dir, "\\:\x00") {
		return checkName(directory, name)
	}
	return checkName(directory, base)
}

// samePath reports whether two paths name one place, whose case Windows ignores.
func samePath(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	return a == b || runtime.GOOS == "windows" && strings.EqualFold(a, b)
}

// endsIn reports whether a path is of the file name in some folder.
func endsIn(p, name string) bool {
	at := len(p) - len(name)
	return at > 0 && filepath.ToSlash(p[at-1:at]) == "/" && samePath(p[at:], name)
}

func (f folder) file(name string) string { return filepath.Join(f.path, filepath.FromSlash(name)) }

// modelDir is the folder's path as a model's modelDir field gives it; LoRAs have one folder, so none.
func (f folder) modelDir(directory string) string {
	if directory != "models" {
		return ""
	}
	return f.path
}

// target finds the folder a new file goes into: the one at dir, or the first when dir is empty.
func (s *Server) target(w http.ResponseWriter, directory, dir string) (folder, bool) {
	folders := s.folders[directory]
	if dir == "" {
		return folders[0], true
	}
	i := slices.IndexFunc(folders, func(f folder) bool { return samePath(f.path, dir) })
	if i < 0 {
		problem(w, http.StatusBadRequest, "Choose one of the "+directory+" folders")
		return folder{}, false
	}
	return folders[i], true
}

// locate finds the folder holding a regular file: the one at dir, or whichever has it when dir is
// empty. A name in several folders must say which, so nothing changes the wrong copy.
func (s *Server) locate(w http.ResponseWriter, directory, dir, name string) (folder, bool) {
	var found []folder
	for _, f := range s.folders[directory] {
		if dir != "" && !samePath(f.path, dir) {
			continue
		}
		if _, err := f.root.Lstat(name); !errors.Is(err, fs.ErrNotExist) {
			found = append(found, f)
		}
	}
	switch len(found) {
	case 0:
		problem(w, http.StatusNotFound, "File not found")
		return folder{}, false
	case 1:
		return found[0], regular(w, found[0].root, name)
	}
	problem(w, http.StatusConflict, "The file is in more than one folder; say which")
	return folder{}, false
}

// settled locates a listed file no download is writing. Callers hold s.mu.
func (s *Server) settled(w http.ResponseWriter, directory, dir, name string) (folder, bool) {
	if err := checkListed(directory, name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return folder{}, false
	}
	if s.busy(directory, name) {
		problem(w, http.StatusConflict, "The file is still downloading")
		return folder{}, false
	}
	return s.locate(w, directory, dir, name)
}

// taken reports whether any of a directory's folders has the name or a download is writing it, as
// Radiance's model names come from file names. Callers hold s.mu.
func (s *Server) taken(directory, name string) bool {
	return s.busy(directory, name) || slices.ContainsFunc(s.folders[directory], func(f folder) bool {
		_, err := f.root.Lstat(name)
		return err == nil
	})
}

// listFolders answers where the agent keeps Radiance's files, by the name of Studio's setting for each.
func (s *Server) listFolders(w http.ResponseWriter, _ *http.Request) {
	models := s.modelDirs()
	reply(w, http.StatusOK, map[string]string{"lora-dir": s.folders["loras"][0].path, "model-dir": models[0],
		"extra-model-dirs": strings.Join(models[1:], ", "), "radiance-config": s.cfg.Fleet})
}

func (s *Server) modelDirs() []string {
	var dirs []string
	for _, f := range s.folders["models"] {
		dirs = append(dirs, f.path)
	}
	return dirs
}

func (s *Server) list(w http.ResponseWriter, _ *http.Request) {
	listing := Listing{Files: []File{}, Downloads: []Download{}, Disks: []Disk{}, ModelDirs: s.modelDirs()}
	// Before the files, so one that lands meanwhile is never listed as finished yet missing.
	s.mu.Lock()
	for _, d := range s.downloads {
		listing.Downloads = append(listing.Downloads, d.Download)
	}
	s.mu.Unlock()
	// Directories on one disk report it once, naming each of them.
	disks := map[uint64]int{}
	for _, directory := range slices.Sorted(maps.Keys(directories)) {
		for _, f := range s.folders[directory] {
			if free, total, id, ok := disk.Usage(f.path); ok {
				i, seen := disks[id]
				if !seen {
					i = len(listing.Disks)
					disks[id] = i
					listing.Disks = append(listing.Disks, Disk{Free: free, Total: total})
				}
				d := &listing.Disks[i]
				if !slices.Contains(d.Directories, directory) {
					d.Directories = append(d.Directories, directory)
				}
				if directory == "models" {
					d.ModelDirs = append(d.ModelDirs, f.path)
				}
			}
			files, err := f.list(directory)
			if err != nil {
				problem(w, http.StatusInternalServerError, "Could not list "+f.path)
				return
			}
			listing.Files = append(listing.Files, files...)
		}
	}
	slices.SortFunc(listing.Downloads, func(a, b Download) int { return cmp.Compare(a.Started, b.Started) })
	reply(w, http.StatusOK, listing)
}

// list reads the files of one of a directory's folders.
func (f folder) list(directory string) ([]File, error) {
	var files []File
	err := fs.WalkDir(f.root.FS(), ".", func(p string, entry fs.DirEntry, err error) error {
		switch {
		case err != nil:
			return err
		case p == ".":
			return nil
		case strings.HasPrefix(entry.Name(), "."):
			if entry.IsDir() && strings.Contains(p, "/") {
				return fs.SkipDir
			}
			return nil
		case entry.IsDir():
			if !directories[directory].nested || strings.Contains(p, "/") {
				return fs.SkipDir
			}
			return nil
		case !entry.Type().IsRegular() || checkListed(directory, p) != nil:
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		file := File{Directory: directory, ModelDir: f.modelDir(directory), Name: p, Path: f.file(p), Size: info.Size(), Modified: info.ModTime().UnixMilli()}
		if directory == "loras" {
			file.Metadata = readMetadata(f.root, p)
		}
		files = append(files, file)
		return nil
	})
	return files, err
}

// busy reports whether a download in flight writes the file.
func (s *Server) busy(directory, name string) bool {
	for _, d := range s.downloads {
		if d.Active() && d.Directory == directory && samePath(d.Name, name) {
			return true
		}
	}
	return false
}

func (s *Server) remove(w http.ResponseWriter, r *http.Request) {
	directory, name := r.PathValue("directory"), r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	f, ok := s.settled(w, directory, r.URL.Query().Get("modelDir"), name)
	if !ok {
		return
	}
	if err := f.root.Remove(name); err != nil {
		slog.Error("studio-agent could not remove a file", "directory", directory, "name", name, "error", err)
		problem(w, http.StatusInternalServerError, "Could not remove the file")
		return
	}
	if directory == "loras" {
		_ = writeMetadata(f.root, name, nil)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) source(raw string) (Source, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Host == "" {
		return Source{}, false
	}
	for _, source := range s.cfg.Sources {
		if origin, err := url.Parse(source.Origin); err == nil && origin.Scheme == u.Scheme && strings.EqualFold(origin.Host, u.Host) {
			return source, true
		}
	}
	return Source{}, u.Scheme == "https"
}

func (s *Server) start(w http.ResponseWriter, r *http.Request) {
	var req Request
	if !decode(w, r, 64<<10, &req) {
		return
	}
	req.SHA256 = strings.ToLower(req.SHA256)
	source, ok := s.source(req.URL)
	if !ok {
		problem(w, http.StatusBadRequest, "Give an HTTPS download link")
		return
	}
	if req.Name == "" {
		if req.Name = sourceName(r.Context(), source, req.URL); req.Name == "" {
			problem(w, http.StatusBadRequest, "Name the file; its link doesn't say what it is called")
			return
		}
	}
	if err := checkName(req.Directory, req.Name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Metadata != nil && (req.Directory != "loras" || !validMetadata(req.Metadata)) {
		problem(w, http.StatusBadRequest, "Only a LoRA takes metadata, as a JSON object")
		return
	}
	if req.SHA256 != "" && !isSHA256(req.SHA256) {
		problem(w, http.StatusBadRequest, "Give the checksum as 64 hexadecimal digits")
		return
	}
	f, ok := s.target(w, req.Directory, req.ModelDir)
	if !ok {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.taken(req.Directory, req.Name) {
		problem(w, http.StatusConflict, "The file already exists or is downloading")
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	d := &download{source: source, folder: f, cancel: cancel, changed: make(chan struct{}),
		ID: rand.Text(), URL: req.URL, Directory: req.Directory, ModelDir: f.modelDir(req.Directory), Name: req.Name, Path: f.file(req.Name),
		State: Queued, SHA256: req.SHA256, Started: time.Now().UnixMilli(), metadata: req.Metadata}
	s.begin(w, d, func() { s.run(ctx, d) })
}

// begin lists a download or move, answers it as it starts and works on it. Callers hold s.mu.
func (s *Server) begin(w http.ResponseWriter, d *download, work func()) {
	s.downloads[d.ID] = d
	s.prune()
	reply(w, http.StatusAccepted, d.Download)
	s.workers.Go(work)
}

// prune forgets the oldest finished downloads beyond the kept number. Callers hold s.mu.
func (s *Server) prune() {
	var finished []*download
	for _, d := range s.downloads {
		if !d.Active() {
			finished = append(finished, d)
		}
	}
	slices.SortFunc(finished, func(a, b *download) int { return cmp.Compare(a.Finished, b.Finished) })
	for len(finished) > kept {
		delete(s.downloads, finished[0].ID)
		finished = finished[1:]
	}
}

// update changes a download and wakes its watchers.
func (s *Server) update(d *download, change func(*Download)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	change(&d.Download)
	close(d.changed)
	d.changed = make(chan struct{})
}

func (s *Server) lookup(w http.ResponseWriter, r *http.Request) (*download, bool) {
	s.mu.Lock()
	d, ok := s.downloads[r.PathValue("id")]
	s.mu.Unlock()
	if !ok {
		problem(w, http.StatusNotFound, "Download not found")
	}
	return d, ok
}

func (s *Server) snapshot(d *download) (Download, chan struct{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return d.Download, d.changed
}

func (s *Server) get(w http.ResponseWriter, r *http.Request) {
	if d, ok := s.lookup(w, r); ok {
		current, _ := s.snapshot(d)
		reply(w, http.StatusOK, current)
	}
}

// events streams a download's state as JSON lines until it finishes.
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	d, ok := s.lookup(w, r)
	if !ok {
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	flusher, _ := w.(http.Flusher)
	encoder := json.NewEncoder(w)
	for {
		current, changed := s.snapshot(d)
		if encoder.Encode(current) != nil {
			return
		}
		if flusher != nil {
			flusher.Flush()
		}
		if !current.Active() {
			return
		}
		select {
		case <-changed:
		case <-r.Context().Done():
			return
		}
	}
}

func (s *Server) cancel(w http.ResponseWriter, r *http.Request) {
	d, ok := s.lookup(w, r)
	if !ok {
		return
	}
	s.mu.Lock()
	current := d.Download
	if !current.Active() {
		delete(s.downloads, d.ID)
		// Forgetting an unfinished download discards what it kept to resume from; a move keeps nothing.
		if current.State != Done && current.From == "" && !s.busy(current.Directory, current.Name) {
			_ = d.folder.root.Remove(tempName(current.Name))
		}
	}
	s.mu.Unlock()
	if current.Active() {
		d.cancel()
		// The worker records the cancellation once it has let go of its temp file.
		<-s.ended(d)
		current, _ = s.snapshot(d)
	}
	reply(w, http.StatusOK, current)
}

// ended closes once a download has finished.
func (s *Server) ended(d *download) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			current, changed := s.snapshot(d)
			if !current.Active() {
				return
			}
			<-changed
		}
	}()
	return done
}
