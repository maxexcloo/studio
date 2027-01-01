// Package files is the model and LoRA files beside Radiance, which studio-agent manages: listing, finding,
// downloading, moving, renaming and removing them. It follows each download to its end and puts what landed to
// use: a LoRA gets a record, filled in, and a model joins the fleet.
package files

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/details"
	"github.com/maxexcloo/studio/internal/library/fleet"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Service manages the files.
type Service struct {
	*core.Service
	fleet   *fleet.Service
	details *details.Service
	// hub is Hugging Face's API, which New's search reads.
	hub *remote.Client
	// titles are the names of what the downloads Studio started bring, by download ID, from their
	// source's metadata, until a Library record names them.
	titles sync.Map
	// following holds the IDs of the downloads being followed, so none is followed twice.
	following sync.Map
}

func New(c *core.Service, f *fleet.Service, d *details.Service, hub *remote.Client) *Service {
	return &Service{Service: c, fleet: f, details: d, hub: hub}
}

// listedFile is a file beside Radiance; Item is the ID of the Library model or LoRA it holds, where there is one, and Orphaned marks a model file no fleet entry loads, known
// only while the fleet file can be read.
type listedFile struct {
	agent.File
	Item     string `json:"item,omitempty"`
	Orphaned bool   `json:"orphaned,omitempty"`
}

type fileListing struct {
	Files     []listedFile     `json:"files"`
	Downloads []agent.Download `json:"downloads"`
	Disks     []agent.Disk     `json:"disks"`
	ModelDirs []string         `json:"modelDirs"`
}

type downloadListing struct {
	Downloads []titledDownload `json:"downloads"`
}

// titledDownload is a download with the name of what it brings, for Activity: its Library record's
// name once it has one, else its source's name for it; empty where neither is known.
type titledDownload struct {
	agent.Download
	Title string `json:"title,omitempty"`
}

// Last reports whether the download has ended, however it did.
func (d titledDownload) Last() bool { return !d.Active() }

// titled names downloads by their Library records, else by what their sources called them.
func (s *Service) titled(ctx context.Context, downloads []agent.Download) []titledDownload {
	out := make([]titledDownload, len(downloads))
	if len(downloads) == 0 {
		return out
	}
	names := map[[2]string]string{}
	stems := make([]string, len(downloads))
	for i, d := range downloads {
		stems[i] = strings.TrimSuffix(d.Name, path.Ext(d.Name))
	}
	named, _ := json.Marshal(stems)
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind, id, name FROM library_items WHERE owner_id=0 AND kind IN ('loras', 'models')
			AND id IN (SELECT value FROM json_each(?))`, string(named))
		if err != nil {
			return err
		}
		_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
			var kind, id, name string
			err = rows.Scan(&kind, &id, &name)
			names[[2]string{kind, id}] = name
			return none, err
		})
		return err
	}); err != nil && ctx.Err() == nil {
		slog.Warn("read the names of downloads", "error", err)
	}
	for i, d := range downloads {
		out[i] = titledDownload{Download: d}
		kind := map[string]string{"loras": "loras", records.ModelKind: records.ModelKind}[d.Directory]
		if kind == "" {
			continue
		}
		if name, ok := names[[2]string{kind, stems[i]}]; ok {
			out[i].Title = name
		} else if title, ok := s.titles.Load(d.ID); ok {
			out[i].Title = title.(string)
		}
	}
	return out
}

// Downloads lists only the downloads in flight, for Activity, without matching each file to the
// fleet and Library as files does.
func (s *Service) Downloads(ctx context.Context, a accounts.Account, _ plugin.None) (downloadListing, error) {
	if err := s.MayManageFiles(a); err != nil {
		return downloadListing{}, err
	}
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return downloadListing{}, plugin.DownloadError(err)
	}
	return downloadListing{Downloads: s.titled(ctx, listing.Downloads)}, nil
}

// List lists the model and LoRA files beside Radiance and the downloads in flight. A LoRA file
// has type "lora" and its record's family, matched by the file's stem. A model file is matched to
// the fleet model that names it, or by its stem while the fleet can't be read, and takes the type
// its Library record names, else the kind of the card Studio last saw, and its card's family.
func (s *Service) List(ctx context.Context, a accounts.Account, _ plugin.None) (fileListing, error) {
	if err := s.MayManageFiles(a); err != nil {
		return fileListing{}, err
	}
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return fileListing{}, plugin.DownloadError(err)
	}
	live, err := s.Radiance.FleetLoad(ctx)
	if err != nil {
		slog.Warn("Studio could not read Radiance's fleet to match model files", "error", err)
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Studio could not read Radiance's cards to name model files' families", "error", err)
	}
	families := map[string]string{}
	brands := radiance.Brands(models)
	for _, m := range models {
		if m.Metadata.FamilyName != "" {
			families[m.ID] = cmp.Or(brands[m.Metadata.FamilyName], modelnames.FromID(m.Metadata.FamilyName))
		}
	}
	byFile := map[string]string{}
	for _, m := range live.Models {
		if !m.Adapter && m.File != "" {
			byFile[m.File] = m.ID
		}
	}
	entries, err := s.Agent.Fleet(ctx)
	loaded := fleet.Referenced(entries)
	if err != nil {
		slog.Warn("Studio could not read Radiance's fleet file to find orphaned model files", "error", err)
		loaded = nil
	}
	known, err := s.Store.Models.ModelCapabilities(ctx)
	if err != nil {
		return fileListing{}, err
	}
	type record struct{ kind, family string }
	saved := map[string]record{}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind,id,coalesce(data->>'kind',''),coalesce(family,'')
			FROM library_items WHERE owner_id=0 AND kind IN ('loras',?)`, records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var directory, id string
			var r record
			if err := rows.Scan(&directory, &id, &r.kind, &r.family); err != nil {
				return err
			}
			saved[directory+"/"+id] = r
		}
		return rows.Err()
	})
	if err != nil {
		return fileListing{}, err
	}
	out := fileListing{Files: make([]listedFile, len(listing.Files)), Downloads: listing.Downloads, Disks: listing.Disks, ModelDirs: listing.ModelDirs}
	// Of copies of a file in several models folders, only the one the fleet file names is loaded.
	exact := map[string]bool{}
	for _, file := range listing.Files {
		if loaded[file.Path] != "" {
			exact[file.Name] = true
		}
	}
	for n, file := range listing.Files {
		out.Files[n].File = file
		id := strings.TrimSuffix(file.Name, path.Ext(file.Name))
		if file.Directory == records.ModelKind {
			// Radiance names a model's file by base name, so it can match only a top-level file exactly.
			id = cmp.Or(byFile[file.Name], loaded[file.Path], byFile[path.Base(file.Name)], id)
			out.Files[n].Orphaned = loaded != nil && loaded[file.Path] == "" && (byFile[file.Name] == "" || exact[file.Name])
		}
		r, recorded := saved[file.Directory+"/"+id]
		if recorded || file.Directory == records.ModelKind && (known[id] != nil || families[id] != "") {
			out.Files[n].Item = id
		}
		if file.Directory == "loras" {
			r.kind = "lora"
		} else if card := known[id]; r.kind == "" && card != nil {
			var m radiance.Model
			if json.Unmarshal(card, &m.Capabilities) == nil {
				if kind := capability.ModelCapabilities(m).Kind; kind != "unknown" {
					r.kind = kind
				}
			}
		}
		out.Files[n].Type, out.Files[n].Family = r.kind, r.family
		if file.Directory == records.ModelKind {
			out.Files[n].Family = families[id]
		}
	}
	return out, nil
}

type downloadForm struct {
	URL       string `json:"url"`
	Directory string `json:"directory"`
	// ModelDir is the models folder it goes into, the first when empty.
	ModelDir string `json:"modelDir,omitempty"`
	Name     string `json:"name,omitempty"`
	SHA256   string `json:"sha256,omitempty"`
}

// Add downloads an HTTPS link, such as a Hugging Face or Civitai one. Radiance finds a LoRA in its lora-dir on
// the next request that names it, so a finished download is usable without a restart.
func (s *Service) Add(ctx context.Context, a accounts.Account, in downloadForm) (agent.Download, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	link, err := url.Parse(in.URL)
	if err != nil || len(in.URL) > records.MaxLink {
		return agent.Download{}, plugin.ToolError{Message: "Give an HTTPS download link"}
	}
	// A Hugging Face page link names the same file as its download link.
	if strings.EqualFold(link.Hostname(), "huggingface.co") {
		link.Path = strings.Replace(link.Path, "/blob/", "/resolve/", 1)
	}
	// A link that doesn't end in a file's name, such as Civitai's, leaves the agent to ask its source.
	if in.Name == "" && path.Ext(link.Path) != "" {
		in.Name = path.Base(link.Path)
	}
	d, err := s.Download(ctx, agent.Request{URL: link.String(), Directory: in.Directory, ModelDir: in.ModelDir, Name: in.Name, SHA256: in.SHA256})
	return d, plugin.DownloadError(err)
}

// FileUpload is a file as Upload is sent it.
type FileUpload struct {
	namedFile
	plugin.File
}

// Upload streams a file from the browser onto Radiance's disks, which may take far longer
// than the server's usual read deadline.
func (s *Service) Upload(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	if !plugin.Respond(w, s.MayManageFiles(a), "") {
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	file, err := s.Agent.Upload(r.Context(), r.PathValue("directory"), r.URL.Query().Get("modelDir"), r.PathValue("name"), r.Body)
	if !plugin.Respond(w, plugin.DownloadError(err), "") {
		return
	}
	switch file.Directory {
	case "loras":
		s.GoTask(func() { s.recordNewLora(s.Context, file.Name) })
	case records.ModelKind:
		s.GoTask(func() { s.fleet.Join(s.Context, file.Name, file.Path) })
	}
	plugin.JSON(w, 201, file)
}

// namedFile is a route's file: the folder and name it is under.
type namedFile struct {
	Directory string `json:"-" path:"directory"`
	File      string `json:"-" path:"name"`
	// ModelDir is the models folder, needed only for a name in several.
	ModelDir string `json:"-" query:"modelDir"`
}

// FolderFile is a file by its folder and name.
type FolderFile struct {
	Directory string `json:"directory"`
	ModelDir  string `json:"modelDir,omitempty"`
	Name      string `json:"name"`
}

// Remove removes a file for the administrator who asks.
func (s *Service) Remove(ctx context.Context, a accounts.Account, in namedFile) (FolderFile, error) {
	if err := s.MayManageFiles(a); err != nil {
		return FolderFile{}, err
	}
	file := FolderFile{in.Directory, in.ModelDir, in.File}
	return file, plugin.DownloadError(s.Drop(ctx, file))
}

// Drop removes a file beside Radiance and tells every administrator it went.
func (s *Service) Drop(ctx context.Context, file FolderFile) error {
	if err := s.Agent.Remove(ctx, file.Directory, file.ModelDir, file.Name); err != nil {
		return err
	}
	s.fileRemoved(ctx, file)
	return nil
}

func (s *Service) fileRemoved(ctx context.Context, file FolderFile) {
	for _, id := range s.Administrators(ctx) {
		fileGone.Publish(s.Publish, id, file)
	}
}

type downloadID struct {
	ID string `json:"-" path:"id"`
}

// Cancel stops a download in flight, or clears a finished one from the list.
func (s *Service) Cancel(ctx context.Context, a accounts.Account, in downloadID) (agent.Download, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	d, err := s.Agent.Cancel(ctx, in.ID)
	if err != nil {
		return agent.Download{}, plugin.DownloadError(err)
	}
	s.announce(ctx, d)
	return d, nil
}

// Download starts a download and follows it, telling administrators how it goes.
func (s *Service) Download(ctx context.Context, request agent.Request) (agent.Download, error) {
	d, err := s.Agent.Start(ctx, request)
	if err == nil {
		var source struct {
			Name string `json:"model_name"`
		}
		if json.Unmarshal(request.Metadata, &source) == nil && source.Name != "" {
			s.titles.Store(d.ID, source.Name)
		}
		s.GoTask(func() { s.follow(d.ID) })
	}
	return d, err
}

// followWait is how long Studio waits before following again a download whose stream dropped,
// doubling up to followMost while studio-agent stays away.
const (
	followWait = time.Second
	followMost = time.Minute
)

// follow puts a download to use as it finishes, asking again whenever the connection drops until
// the download ends, studio-agent no longer knows it or Studio stops.
func (s *Service) follow(id string) {
	if _, already := s.following.LoadOrStore(id, true); already {
		return
	}
	defer s.following.Delete(id)
	for wait := followWait; ; {
		heard := false
		err := s.Agent.Follow(s.Context, id, func(d agent.Download) {
			heard = true
			s.advance(d)
		})
		if err == nil || s.Context.Err() != nil {
			return
		}
		if refusal, ok := errors.AsType[*agent.Error](err); ok && refusal.Status == http.StatusNotFound {
			slog.Warn("studio-agent no longer knows a download Studio was following", "id", id)
			return
		}
		if heard {
			wait = followWait
		}
		slog.Warn("Studio lost sight of a download and will look again", "id", id, "wait", wait, "error", err)
		if !s.Pause(wait) {
			return
		}
		wait = min(2*wait, followMost)
	}
}

// advance acts on where a download has got to. A dropped stream can repeat a state, so each step
// does nothing where it is already done.
func (s *Service) advance(d agent.Download) {
	if !d.Active() {
		s.Agent.FilesChanged()
	}
	if d.State == agent.Done && d.Directory == "loras" {
		if err := s.replaceLora(s.Context, d.Name); err != nil {
			slog.Warn("Studio could not replace a LoRA with its update", "file", d.Name, "error", err)
		}
		s.recordNewLora(s.Context, d.Name)
	}
	if d.State == agent.Copied {
		s.settleMove(d)
	}
	s.announce(s.Context, d)
	// Radiance may be busy for minutes, long after the file landed.
	if d.State == agent.Done && d.Directory == records.ModelKind && d.From == "" {
		s.fleet.Join(s.Context, d.Name, d.Path)
	}
}

// FollowRunning picks up, when Studio starts, the downloads still running and those that finished
// without Studio putting them to use.
func (s *Service) FollowRunning(ctx context.Context) {
	listing, err := s.Agent.List(ctx)
	for wait := followWait; err != nil; wait = min(2*wait, followMost) {
		if ctx.Err() == nil {
			slog.Warn("Studio could not list studio-agent's downloads and will ask again", "wait", wait, "error", err)
		}
		if !s.Pause(wait) {
			return
		}
		listing, err = s.Agent.List(ctx)
	}
	for _, d := range listing.Downloads {
		if d.Active() || d.State == agent.Done && d.From == "" && !s.everRecorded(ctx, d) {
			s.GoTask(func() { s.follow(d.ID) })
		}
	}
}

func (s *Service) announce(ctx context.Context, d agent.Download) {
	titled := s.titled(ctx, []agent.Download{d})[0]
	for _, id := range s.Administrators(ctx) {
		downloadMoved.Publish(s.Publish, id, titled)
	}
}

type renameForm struct {
	namedFile
	Name string `json:"name"`
}

// Rename moves a model or LoRA file to another name in its folder; a LoRA's metadata and
// record and a model's fleet entries move with it.
func (s *Service) Rename(ctx context.Context, a accounts.Account, in renameForm) (agent.File, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.File{}, err
	}
	file, err := s.Agent.Rename(ctx, in.Directory, in.ModelDir, in.File, in.Name)
	if err != nil {
		return agent.File{}, plugin.DownloadError(err)
	}
	if in.Directory == "loras" {
		if err := s.moveLora(ctx, strings.TrimSuffix(in.File, ".safetensors"), strings.TrimSuffix(file.Name, ".safetensors"), 0, nil); err != nil {
			slog.Error("move a renamed LoRA's record", "error", err)
		}
	}
	s.fileRemoved(ctx, FolderFile{in.Directory, in.ModelDir, in.File})
	// The agent repointed the model's fleet entries, which Radiance reads again; where it can't yet,
	// the fleet reads as stale until it has.
	if in.Directory == "models" {
		if err := s.fleet.Reload(context.WithoutCancel(ctx)); err != nil {
			slog.Error("Radiance did not reload its fleet file after a model file moved", "error", err)
		}
		s.fleet.FleetChanged(ctx)
	}
	return file, nil
}

type checksum struct {
	SHA256 string `json:"sha256"`
}

// Checksum reads a file through for its SHA-256, to compare with the one its source publishes.
func (s *Service) Checksum(ctx context.Context, a accounts.Account, in FolderFile) (checksum, error) {
	if err := s.MayManageFiles(a); err != nil {
		return checksum{}, err
	}
	sum, err := s.Agent.Checksum(ctx, in.Directory, in.ModelDir, in.Name)
	return checksum{sum}, plugin.DownloadError(err)
}

var (
	downloadMoved = events.Of[titledDownload]("library.download")
	fileGone      = events.Of[FolderFile]("library.file.removed")
)
