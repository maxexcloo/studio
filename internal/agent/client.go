// Package agent manages Radiance's model and LoRA files and its fleet file for Studio: downloads,
// renames, checksums, LoRA metadata and fleet entries. The server runs beside Radiance
// (cmd/studio-agent) or inside Studio (Start); Studio reaches it through Client.
package agent

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"
)

// Download states.
const (
	Queued      = "queued"
	Downloading = "downloading"
	// Checking reads a move's copy back, and Copied waits for Studio to have Radiance use it.
	Checking  = "checking"
	Copied    = "copied"
	Done      = "done"
	Failed    = "failed"
	Cancelled = "cancelled"
)

// Request asks for one file from a source URL into a directory.
type Request struct {
	URL       string `json:"url"`
	Directory string `json:"directory"`
	// ModelDir is the models folder it goes into, the first when empty.
	ModelDir string `json:"modelDir,omitempty"`
	// Name may be empty for the agent to ask the source what the file is called.
	Name string `json:"name"`
	// SHA256 is the checksum the source publishes, when the caller knows it.
	SHA256 string `json:"sha256,omitempty"`
	// Metadata is a LoRA's facts, written beside it as JSON once it lands.
	Metadata json.RawMessage `json:"metadata,omitempty"`
}

// Move asks for a model file in the models folder From to go to the one at To.
type Move struct {
	Name string `json:"name"`
	// From may be empty when only one folder has the file.
	From string `json:"from,omitempty"`
	To   string `json:"to"`
}

type Download struct {
	ID        string `json:"id"`
	URL       string `json:"url"`
	Directory string `json:"directory"`
	// ModelDir is the models folder a model lands in, and From the one a move takes it from; a
	// download has no From.
	ModelDir string `json:"modelDir,omitempty"`
	From     string `json:"from,omitempty"`
	Name     string `json:"name"`
	// Path is where the file lands inside the pod, the path Radiance sees.
	Path     string `json:"path"`
	State    string `json:"state"`
	Received int64  `json:"received"`
	Total    int64  `json:"total,omitempty"`
	// Rate is the bytes arriving each second while downloading.
	Rate int64 `json:"rate,omitempty"`
	// Reconnecting marks a running download waiting to try again after its connection dropped.
	Reconnecting bool   `json:"reconnecting,omitempty"`
	SHA256       string `json:"sha256,omitempty"`
	// Verified reports that the file matched a checksum its source published.
	Verified bool   `json:"verified"`
	Error    string `json:"error,omitempty"`
	// Page is the source's page for a file it refused, where its licence is accepted.
	Page     string `json:"page,omitempty"`
	Started  int64  `json:"started"`
	Finished int64  `json:"finished,omitempty"`
}

// Active reports whether a download or move is still queued or running.
func (d Download) Active() bool {
	return d.State == Queued || d.State == Downloading || d.State == Checking || d.State == Copied
}

type File struct {
	Directory string `json:"directory"`
	// ModelDir is the models folder a model is in.
	ModelDir string `json:"modelDir,omitempty"`
	Name     string `json:"name"`
	Path     string `json:"path"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
	// Metadata is a LoRA's metadata file, a JSON object.
	Metadata json.RawMessage `json:"metadata,omitempty"`
	// Type and Family are what Studio's Library records say of the file; the agent sets neither.
	Type   string `json:"type,omitempty"`
	Family string `json:"family,omitempty"`
}

// Disk is the space on one disk, the directories on it and which models folders are.
type Disk struct {
	Directories []string `json:"directories"`
	ModelDirs   []string `json:"modelDirs,omitempty"`
	Free        int64    `json:"free"`
	Total       int64    `json:"total"`
}

type Listing struct {
	Files     []File     `json:"files"`
	Downloads []Download `json:"downloads"`
	Disks     []Disk     `json:"disks"`
	// ModelDirs are the models folders, the one downloads go into by default first.
	ModelDirs []string `json:"modelDirs"`
}

// Error is the agent's refusal, with its message.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string {
	return fmt.Sprintf("Studio Agent returned HTTP %d: %s", e.Status, e.Message)
}

type Client struct {
	base string
	key  string
	http *http.Client
	// patient waits as long as the agent takes to begin its answer.
	patient *http.Client
	// local is studio-agent run inside Studio, which is no outside service.
	local bool
	// changes counts what changed the files List reads, whichever part of Studio changed them.
	changes atomic.Int64
}

// Changes is how many times Studio has changed the files beside Radiance, so whoever keeps a
// listing can tell that it is out of date.
func (c *Client) Changes() int64 { return c.changes.Load() }

// FilesChanged counts a change the agent made by itself, such as a download landing.
func (c *Client) FilesChanged() { c.changes.Add(1) }

// URL is the address of studio-agent beside Radiance, or nothing where Studio runs it itself.
func (c *Client) URL() string {
	if c.local {
		return ""
	}
	return c.base
}

func NewClient(base, key string) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 2 * time.Minute
	return &Client{base: strings.TrimRight(base, "/"), key: key, http: &http.Client{Transport: transport}, patient: &http.Client{}}
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	return c.call(ctx, method, path, "", body, out)
}

// call sends a JSON request, naming the fleet file's version when ifMatch is set.
func (c *Client) call(ctx context.Context, method, path, ifMatch string, body, out any) error {
	var reader io.Reader
	var contentType string
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(raw)
		contentType = "application/json"
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	res, err := c.send(ctx, method, path, ifMatch, contentType, reader)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if out == nil {
		return nil
	}
	return json.NewDecoder(res.Body).Decode(out)
}

func (c *Client) send(ctx context.Context, method, path, ifMatch, contentType string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if ifMatch != "" {
		req.Header.Set("If-Match", `"`+ifMatch+`"`)
	}
	client := c.http
	if path == checksums {
		client = c.patient
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 300 {
		defer res.Body.Close()
		var problem struct{ Error string }
		_ = json.NewDecoder(io.LimitReader(res.Body, 4<<10)).Decode(&problem)
		return nil, &Error{Status: res.StatusCode, Message: problem.Error}
	}
	return res, nil
}

func (c *Client) List(ctx context.Context) (Listing, error) {
	var listing Listing
	return listing, c.do(ctx, http.MethodGet, "/v1/files", nil, &listing)
}

// Folders is where the agent keeps Radiance's files, by the name of Studio's setting for each.
func (c *Client) Folders(ctx context.Context) (map[string]string, error) {
	var folders map[string]string
	return folders, c.do(ctx, http.MethodGet, "/v1/folders", nil, &folders)
}

func (c *Client) Start(ctx context.Context, r Request) (Download, error) {
	var d Download
	return d, c.do(ctx, http.MethodPost, "/v1/downloads", r, &d)
}

// Cancel stops a download in flight, or forgets a finished one and the partial file it kept.
func (c *Client) Cancel(ctx context.Context, id string) (Download, error) {
	var d Download
	return d, c.do(ctx, http.MethodDelete, "/v1/downloads/"+url.PathEscape(id), nil, &d)
}

// filePath is a file's address under a route; modelDir says which models folder, where a caller knows.
func filePath(route, directory, modelDir, name string) string {
	path := "/v1/" + route + "/" + url.PathEscape(directory) + "/" + escapeName(name)
	if modelDir != "" {
		path += "?modelDir=" + url.QueryEscape(modelDir)
	}
	return path
}

func (c *Client) Remove(ctx context.Context, directory, modelDir, name string) error {
	defer c.FilesChanged()
	return c.do(ctx, http.MethodDelete, filePath("files", directory, modelDir, name), nil, nil)
}

// Rename moves a file to another name in its folder.
func (c *Client) Rename(ctx context.Context, directory, modelDir, name, to string) (File, error) {
	defer c.FilesChanged()
	var f File
	return f, c.do(ctx, http.MethodPatch, filePath("files", directory, modelDir, name), map[string]string{"name": to}, &f)
}

// Move starts copying a model file to another models folder, followed as a download is. Once it is
// Copied, PreviewMove and RepointMove change the fleet file and FinishMove removes the old file.
func (c *Client) Move(ctx context.Context, m Move) (Download, error) {
	var d Download
	return d, c.do(ctx, http.MethodPost, "/v1/moves", m, &d)
}

// PreviewMove answers the fleet file RepointMove would write, writing nothing.
func (c *Client) PreviewMove(ctx context.Context, version, id string) (string, error) {
	var p Preview
	return p.Text, c.call(ctx, http.MethodPut, "/v1/moves/"+url.PathEscape(id)+"/fleet?preview=1", version, nil, &p)
}

// RepointMove names a copied file's new path in the fleet entries that named its old one.
func (c *Client) RepointMove(ctx context.Context, version, id string) (Fleet, error) {
	var f Fleet
	return f, c.call(ctx, http.MethodPut, "/v1/moves/"+url.PathEscape(id)+"/fleet", version, nil, &f)
}

// FinishMove removes a copied file's old copy, or its new one when reason says why Radiance can't use it.
func (c *Client) FinishMove(ctx context.Context, id, reason string) (Download, error) {
	var d Download
	return d, c.do(ctx, http.MethodPost, "/v1/moves/"+url.PathEscape(id)+"/finish", map[string]string{"error": reason}, &d)
}

// Upload streams a new file into a directory, a model into modelDir or the first models folder; the agent refuses a name already taken.
func (c *Client) Upload(ctx context.Context, directory, modelDir, name string, body io.Reader) (File, error) {
	defer c.FilesChanged()
	var f File
	res, err := c.send(ctx, http.MethodPut, filePath("files", directory, modelDir, name), "", "application/octet-stream", body)
	if err != nil {
		return f, err
	}
	defer res.Body.Close()
	return f, json.NewDecoder(res.Body).Decode(&f)
}

// checksums is answered only once a file has been read through.
const checksums = "/v1/checksums"

// Checksum reads a file through for its SHA-256, which takes as long as the disk needs.
func (c *Client) Checksum(ctx context.Context, directory, modelDir, name string) (string, error) {
	payload, err := json.Marshal(struct {
		Directory string `json:"directory"`
		ModelDir  string `json:"modelDir"`
		Name      string `json:"name"`
	}{directory, modelDir, name})
	if err != nil {
		return "", err
	}
	var out struct{ SHA256 string }
	res, err := c.send(ctx, http.MethodPost, checksums, "", "application/json", bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	err = json.NewDecoder(res.Body).Decode(&out)
	return out.SHA256, err
}

// Header reads a safetensors file's own metadata, empty for a file without it.
func (c *Client) Header(ctx context.Context, directory, name string) (map[string]string, error) {
	var metadata map[string]string
	return metadata, c.do(ctx, http.MethodGet, filePath("headers", directory, "", name), nil, &metadata)
}

// Sizing reads a GGUF or safetensors model file's header for its weight size and KV geometry.
func (c *Client) Sizing(ctx context.Context, directory, modelDir, name string) (ModelSizing, error) {
	var sizing ModelSizing
	return sizing, c.do(ctx, http.MethodGet, filePath("sizing", directory, modelDir, name), nil, &sizing)
}

// PatchLoRAMetadata merges a JSON merge patch into a LoRA's metadata file and answers the result.
func (c *Client) PatchLoRAMetadata(ctx context.Context, name string, patch map[string]any) (map[string]any, error) {
	defer c.FilesChanged()
	var merged map[string]any
	return merged, c.do(ctx, http.MethodPatch, "/v1/metadata/loras/"+escapeName(name), patch, &merged)
}

// Fleet reads the model entries of Radiance's fleet file; a 404 Error means the agent has none.
func (c *Client) Fleet(ctx context.Context) (Fleet, error) {
	var f Fleet
	return f, c.do(ctx, http.MethodGet, "/v1/fleet", nil, &f)
}

// FleetConfig reads the full text of Radiance's fleet file; a 404 Error means the agent has none.
func (c *Client) FleetConfig(ctx context.Context) (FleetConfig, error) {
	var cfg FleetConfig
	return cfg, c.do(ctx, http.MethodGet, "/v1/fleet/config", nil, &cfg)
}

// CheckFleetConfig verifies the version and YAML syntax of a fleet config change without writing it.
func (c *Client) CheckFleetConfig(ctx context.Context, version, text string) error {
	return c.call(ctx, http.MethodPut, "/v1/fleet/config", version, map[string]any{"text": text, "checkOnly": true}, nil)
}

// SaveFleetConfig replaces Radiance's fleet file at version, validating that text is a YAML mapping.
func (c *Client) SaveFleetConfig(ctx context.Context, version, text string) (FleetConfig, error) {
	var cfg FleetConfig
	return cfg, c.call(ctx, http.MethodPut, "/v1/fleet/config", version, map[string]any{"text": text}, &cfg)
}

// SetFleetModel adds or replaces a fleet entry's editable keys at the file's version.
func (c *Client) SetFleetModel(ctx context.Context, version string, m FleetModel) (Fleet, error) {
	var f Fleet
	return f, c.call(ctx, http.MethodPut, "/v1/fleet/models/"+url.PathEscape(m.Name), version, m, &f)
}

// PreviewFleetModel answers the fleet file SetFleetModel would write, writing nothing.
func (c *Client) PreviewFleetModel(ctx context.Context, version string, m FleetModel) (string, error) {
	var p Preview
	return p.Text, c.call(ctx, http.MethodPut, "/v1/fleet/models/"+url.PathEscape(m.Name)+"?preview=1", version, m, &p)
}

func (c *Client) RemoveFleetModel(ctx context.Context, version, name string) (Fleet, error) {
	var f Fleet
	return f, c.call(ctx, http.MethodDelete, "/v1/fleet/models/"+url.PathEscape(name), version, nil, &f)
}

// PreviewRemoveFleetModel answers the fleet file RemoveFleetModel would write, writing nothing.
func (c *Client) PreviewRemoveFleetModel(ctx context.Context, version, name string) (string, error) {
	var p Preview
	return p.Text, c.call(ctx, http.MethodDelete, "/v1/fleet/models/"+url.PathEscape(name)+"?preview=1", version, nil, &p)
}

// RestoreFleet puts the fleet file's previous text back, from the version a change left.
func (c *Client) RestoreFleet(ctx context.Context, version string) error {
	return c.call(ctx, http.MethodPost, "/v1/fleet/restore", version, nil, nil)
}

// Follow calls update with each state of a download until it finishes or the stream ends.
func (c *Client) Follow(ctx context.Context, id string, update func(Download)) error {
	res, err := c.send(ctx, http.MethodGet, "/v1/downloads/"+url.PathEscape(id)+"/events", "", "", nil)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	lines := bufio.NewScanner(res.Body)
	for lines.Scan() {
		var d Download
		if err := json.Unmarshal(lines.Bytes(), &d); err != nil {
			return err
		}
		update(d)
		if !d.Active() {
			return nil
		}
	}
	if err := lines.Err(); err != nil {
		return err
	}
	return io.ErrUnexpectedEOF
}

func escapeName(name string) string {
	parts := strings.Split(name, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
