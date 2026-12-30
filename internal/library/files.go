package library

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
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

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
func (l library) titled(ctx context.Context, downloads []agent.Download) []titledDownload {
	out := make([]titledDownload, len(downloads))
	if len(downloads) == 0 {
		return out
	}
	names := map[[2]string]string{}
	_ = l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind, id, name FROM library_items WHERE owner_id=0 AND kind IN ('loras', 'models')`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var kind, id, name string
			if rows.Scan(&kind, &id, &name) == nil {
				names[[2]string{kind, id}] = name
			}
		}
		return rows.Err()
	})
	for i, d := range downloads {
		out[i] = titledDownload{Download: d}
		kind := map[string]string{"loras": "loras", modelKind: modelKind}[d.Directory]
		if kind == "" {
			continue
		}
		if name, ok := names[[2]string{kind, strings.TrimSuffix(d.Name, path.Ext(d.Name))}]; ok {
			out[i].Title = name
		} else if l.titles == nil {
			continue
		} else if title, ok := l.titles.Load(d.ID); ok {
			out[i].Title = title.(string)
		}
	}
	return out
}

// downloads lists only the downloads in flight, for Activity, without matching each file to the
// fleet and Library as files does.
func (l library) downloads(ctx context.Context, a accounts.Account, _ plugin.None) (downloadListing, error) {
	if err := l.MayManageFiles(a); err != nil {
		return downloadListing{}, err
	}
	listing, err := l.Agent.List(ctx)
	if err != nil {
		return downloadListing{}, plugin.DownloadError(err)
	}
	return downloadListing{Downloads: l.titled(ctx, listing.Downloads)}, nil
}

// files lists the model and LoRA files beside Radiance and the downloads in flight. A LoRA file
// has type "lora" and its record's family, matched by the file's stem. A model file is matched to
// the fleet model that names it, or by its stem while the fleet can't be read, and takes the type
// its Library record names, else the kind of the card Studio last saw, and its card's family.
func (l library) files(ctx context.Context, a accounts.Account, _ plugin.None) (fileListing, error) {
	if err := l.MayManageFiles(a); err != nil {
		return fileListing{}, err
	}
	listing, err := l.Agent.List(ctx)
	if err != nil {
		return fileListing{}, plugin.DownloadError(err)
	}
	fleet, err := l.Radiance.FleetLoad(ctx)
	if err != nil {
		slog.Warn("Studio could not read Radiance's fleet to match model files", "error", err)
	}
	models, err := l.Radiance.Catalogue(ctx, l.Store, a)
	if err != nil {
		slog.Warn("Studio could not read Radiance's cards to name model files' families", "error", err)
	}
	families := map[string]string{}
	brands := radiance.Brands(models)
	for _, m := range models {
		if m.Metadata.FamilyName != "" {
			families[m.ID] = cmp.Or(brands[m.Metadata.FamilyName], radiance.ModelName(m.Metadata.FamilyName))
		}
	}
	byFile := map[string]string{}
	for _, m := range fleet.Models {
		if !m.Adapter && m.File != "" {
			byFile[m.File] = m.ID
		}
	}
	entries, err := l.Agent.Fleet(ctx)
	loaded := referenced(entries)
	if err != nil {
		slog.Warn("Studio could not read Radiance's fleet file to find orphaned model files", "error", err)
		loaded = nil
	}
	known, err := l.Store.Models.ModelCapabilities(ctx)
	if err != nil {
		return fileListing{}, err
	}
	type record struct{ kind, family string }
	records := map[string]record{}
	err = l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind,id,coalesce(data->>'kind',''),coalesce(family,'')
			FROM library_items WHERE owner_id=0 AND kind IN ('loras',?)`, modelKind)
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
			records[directory+"/"+id] = r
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
		if file.Directory == modelKind {
			// Radiance names a model's file by base name, so it can match only a top-level file exactly.
			id = cmp.Or(byFile[file.Name], loaded[file.Path], byFile[path.Base(file.Name)], id)
			out.Files[n].Orphaned = loaded != nil && loaded[file.Path] == "" && (byFile[file.Name] == "" || exact[file.Name])
		}
		r, recorded := records[file.Directory+"/"+id]
		if recorded || file.Directory == modelKind && (known[id] != nil || families[id] != "") {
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
		if file.Directory == modelKind {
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

// addFile downloads an HTTPS link, such as a Hugging Face or Civitai one. Radiance finds a LoRA in its lora-dir on
// the next request that names it, so a finished download is usable without a restart.
func (l library) addFile(ctx context.Context, a accounts.Account, in downloadForm) (agent.Download, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	link, err := url.Parse(in.URL)
	if err != nil || len(in.URL) > MaxLink {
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
	d, err := l.download(ctx, agent.Request{URL: link.String(), Directory: in.Directory, ModelDir: in.ModelDir, Name: in.Name, SHA256: in.SHA256})
	return d, plugin.DownloadError(err)
}

type fileUpload struct {
	namedFile
	plugin.File
}

// uploadFile streams a file from the browser onto Radiance's disks, which may take far longer
// than the server's usual read deadline.
func (l library) uploadFile(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	if !plugin.Respond(w, l.MayManageFiles(a), "") {
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	file, err := l.Agent.Upload(r.Context(), r.PathValue("directory"), r.URL.Query().Get("modelDir"), r.PathValue("name"), r.Body)
	if !plugin.Respond(w, plugin.DownloadError(err), "") {
		return
	}
	switch file.Directory {
	case "loras":
		l.goTask(func() { l.recordNewLora(l.Context, file.Name) })
	case modelKind:
		l.goTask(func() { l.joinRadiance(l.Context, file.Name, file.Path) })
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

// folderFile is a file by its folder and name.
type folderFile struct {
	Directory string `json:"directory"`
	ModelDir  string `json:"modelDir,omitempty"`
	Name      string `json:"name"`
}

func (l library) removeFile(ctx context.Context, a accounts.Account, in namedFile) (folderFile, error) {
	if err := l.MayManageFiles(a); err != nil {
		return folderFile{}, err
	}
	file := folderFile{in.Directory, in.ModelDir, in.File}
	return file, plugin.DownloadError(l.dropFile(ctx, file))
}

// dropFile removes a file beside Radiance and tells every administrator it went.
func (l library) dropFile(ctx context.Context, file folderFile) error {
	if err := l.Agent.Remove(ctx, file.Directory, file.ModelDir, file.Name); err != nil {
		return err
	}
	l.fileRemoved(ctx, file)
	return nil
}

func (l library) fileRemoved(ctx context.Context, file folderFile) {
	for _, id := range l.administrators(ctx) {
		fileGone.Publish(l.Publish, id, file)
	}
}

type downloadID struct {
	ID string `json:"-" path:"id"`
}

// cancelDownload stops a download in flight, or clears a finished one from the list.
func (l library) cancelDownload(ctx context.Context, a accounts.Account, in downloadID) (agent.Download, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	d, err := l.Agent.Cancel(ctx, in.ID)
	if err != nil {
		return agent.Download{}, plugin.DownloadError(err)
	}
	l.announce(ctx, d)
	return d, nil
}

// download starts a download and follows it, telling administrators how it goes.
func (l library) download(ctx context.Context, request agent.Request) (agent.Download, error) {
	d, err := l.Agent.Start(ctx, request)
	if err == nil {
		var source struct {
			Name string `json:"model_name"`
		}
		if json.Unmarshal(request.Metadata, &source) == nil && source.Name != "" && l.titles != nil {
			l.titles.Store(d.ID, source.Name)
		}
		l.goTask(func() { l.follow(d.ID) })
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
func (l library) follow(id string) {
	if _, already := l.following.LoadOrStore(id, true); already {
		return
	}
	defer l.following.Delete(id)
	for wait := followWait; ; {
		heard := false
		err := l.Agent.Follow(l.Context, id, func(d agent.Download) {
			heard = true
			l.advance(d)
		})
		if err == nil || l.Context.Err() != nil {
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
		if !l.pause(wait) {
			return
		}
		wait = min(2*wait, followMost)
	}
}

// pause waits, reporting false once Studio stops.
func (l library) pause(wait time.Duration) bool {
	select {
	case <-time.After(wait):
		return true
	case <-l.Context.Done():
		return false
	}
}

// advance acts on where a download has got to. A dropped stream can repeat a state, so each step
// does nothing where it is already done.
func (l library) advance(d agent.Download) {
	if !d.Active() {
		l.Agent.FilesChanged()
	}
	if d.State == agent.Done && d.Directory == "loras" {
		if err := l.replaceLora(l.Context, d.Name); err != nil {
			slog.Warn("Studio could not replace a LoRA with its update", "file", d.Name, "error", err)
		}
		l.recordNewLora(l.Context, d.Name)
	}
	if d.State == agent.Copied {
		l.settleMove(d)
	}
	l.announce(l.Context, d)
	// Radiance may be busy for minutes, long after the file landed.
	if d.State == agent.Done && d.Directory == modelKind && d.From == "" {
		l.joinRadiance(l.Context, d.Name, d.Path)
	}
}

// followRunning picks up, when Studio starts, the downloads still running and those that finished
// without Studio putting them to use.
func (l library) followRunning(ctx context.Context) {
	listing, err := l.Agent.List(ctx)
	for wait := followWait; err != nil; wait = min(2*wait, followMost) {
		if ctx.Err() == nil {
			slog.Warn("Studio could not list studio-agent's downloads and will ask again", "wait", wait, "error", err)
		}
		if !l.pause(wait) {
			return
		}
		listing, err = l.Agent.List(ctx)
	}
	for _, d := range listing.Downloads {
		if d.Active() || d.State == agent.Done && d.From == "" && !l.everRecorded(ctx, d) {
			l.goTask(func() { l.follow(d.ID) })
		}
	}
}

// everRecorded reports whether what a download brought has had a Library record, even one since
// deleted: a model or LoRA a person removed doesn't come back when Studio starts.
func (l library) everRecorded(ctx context.Context, d agent.Download) bool {
	id := strings.TrimSuffix(d.Name, ".safetensors")
	if d.Directory == modelKind {
		id = fleetModelID(d.Name)
	}
	var recorded bool
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM library_item_versions WHERE owner_id=0 AND kind=? AND id=?)", d.Directory, id).Scan(&recorded)
	})
	if err != nil {
		slog.Warn("Studio could not look for a finished download's Library record", "file", d.Name, "error", err)
	}
	return recorded || err != nil
}

func (l library) announce(ctx context.Context, d agent.Download) {
	titled := l.titled(ctx, []agent.Download{d})[0]
	for _, id := range l.administrators(ctx) {
		downloadMoved.Publish(l.Publish, id, titled)
	}
}

func (l library) administrators(ctx context.Context) []int64 {
	ids, err := l.Store.Accounts.AccessRecipients(ctx, 0, "")
	if err != nil {
		slog.Error("find download event recipients", "error", err)
	}
	return ids
}

type renameForm struct {
	namedFile
	Name string `json:"name"`
}

// renameFile moves a model or LoRA file to another name in its folder; a LoRA's metadata and
// record and a model's fleet entries move with it.
func (l library) renameFile(ctx context.Context, a accounts.Account, in renameForm) (agent.File, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.File{}, err
	}
	file, err := l.Agent.Rename(ctx, in.Directory, in.ModelDir, in.File, in.Name)
	if err != nil {
		return agent.File{}, plugin.DownloadError(err)
	}
	if in.Directory == "loras" {
		if err := l.moveLora(ctx, strings.TrimSuffix(in.File, ".safetensors"), strings.TrimSuffix(file.Name, ".safetensors"), 0, nil); err != nil {
			slog.Error("move a renamed LoRA's record", "error", err)
		}
	}
	l.fileRemoved(ctx, folderFile{in.Directory, in.ModelDir, in.File})
	// The agent repointed the model's fleet entries, which Radiance reads again; where it can't yet,
	// the fleet reads as stale until it has.
	if in.Directory == "models" {
		if err := l.reload(context.WithoutCancel(ctx)); err != nil {
			slog.Error("Radiance did not reload its fleet file after a model file moved", "error", err)
		}
		l.fleetChanged(ctx)
	}
	return file, nil
}

type checksum struct {
	SHA256 string `json:"sha256"`
}

// checksum reads a file through for its SHA-256, to compare with the one its source publishes.
func (l library) checksum(ctx context.Context, a accounts.Account, in folderFile) (checksum, error) {
	if err := l.MayManageFiles(a); err != nil {
		return checksum{}, err
	}
	sum, err := l.Agent.Checksum(ctx, in.Directory, in.ModelDir, in.Name)
	return checksum{sum}, plugin.DownloadError(err)
}
