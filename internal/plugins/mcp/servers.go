package mcp

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/wording"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// MaxServerName bounds a server's name, which starts each of its tools' names.
const MaxServerName = 30

const (
	maxAddress     = 2048
	maxServerToken = 8192
	// maxToolName is the longest function name the chat models take.
	maxToolName = 64
	// maxToolText bounds what one call adds to a chat's context, in characters.
	maxToolText = 40_000
	// maxToolImages bounds the pictures one call shows the model.
	maxToolImages = 4
	listTime      = 15 * time.Second
	callTime      = 2 * time.Minute
)

var errServer = plugin.Refuse(http.StatusNotFound, "Server not found")

type outsideServer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Address string `json:"address"`
	// Kept says Studio holds a token for the server.
	Kept bool `json:"kept"`
	// Tools holds what the person chose for the server's tools, by the server's names: "off" keeps
	// one from Chat.
	Tools map[string]string `json:"tools"`
	// Default ticks the server for every new chat.
	Default bool `json:"default"`
	// Shared says an administrator offers the server to everyone; Mine that this account added it,
	// so may change it.
	Shared bool `json:"shared"`
	Mine   bool `json:"mine"`
	sealed []byte
}

func (s *service) outsideServers(ctx context.Context, account int64) ([]outsideServer, error) {
	list := []outsideServer{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		// A server stays offered to everyone only while its owner is an active administrator.
		rows, err := tx.QueryContext(ctx, `SELECT id,name,address,sealed,tools,ticked AND account_id=?1,
				shared AND EXISTS (SELECT 1 FROM accounts WHERE accounts.id=mcp_servers.account_id AND role='administrator' AND disabled=0 AND deleted=0) AS offered,
				account_id=?1 FROM mcp_servers WHERE account_id=?1 OR offered ORDER BY name COLLATE NOCASE,id`, account)
		if err != nil {
			return err
		}
		list, err = database.Collect(rows, func(rows *sql.Rows) (outsideServer, error) {
			var o outsideServer
			var tools string
			if err := rows.Scan(&o.ID, &o.Name, &o.Address, &o.sealed, &tools, &o.Default, &o.Shared, &o.Mine); err != nil {
				return o, err
			}
			o.Kept = o.sealed != nil
			return o, json.Unmarshal([]byte(tools), &o.Tools)
		})
		return err
	})
	return list, err
}

func (s *service) listServers(ctx context.Context, a accounts.Account, _ plugin.None) ([]outsideServer, error) {
	return s.outsideServers(ctx, a.ID)
}

type serverForm struct {
	byID
	Name    string `json:"name"`
	Address string `json:"address"`
	Token   string `json:"token,omitempty"`
}

// saveServer adds a server, or changes the one the path names, once it answers with its tools. A
// change without a token keeps the one Studio holds.
func (s *service) saveServer(ctx context.Context, a accounts.Account, in serverForm) (outsideServer, error) {
	saved := outsideServer{ID: in.ID, Name: strings.TrimSpace(in.Name), Address: strings.TrimSpace(in.Address)}
	in.Token = strings.TrimSpace(in.Token)
	u, err := url.Parse(saved.Address)
	if saved.Name == "" || len(saved.Name) > MaxServerName || len(saved.Address) > maxAddress || len(in.Token) > maxServerToken {
		return saved, plugin.ToolError{Message: "Provide a server name and address"}
	}
	if toolPrefix(saved.Name) == "__" {
		return saved, plugin.ToolError{Message: "Provide a server name with letters or numbers"}
	}
	if err != nil || u.Scheme != "https" && u.Scheme != "http" || u.Host == "" || u.User != nil {
		return saved, plugin.ToolError{Message: "Provide the server's HTTP or HTTPS address"}
	}
	list, err := s.outsideServers(ctx, a.ID)
	if err != nil {
		return saved, err
	}
	added := saved.ID == ""
	if added {
		saved.ID, saved.Tools, saved.Mine = rand.Text(), map[string]string{}, true
	} else if i := slices.IndexFunc(list, func(o outsideServer) bool { return o.ID == saved.ID && o.Mine }); i >= 0 {
		saved.sealed, saved.Tools, saved.Default, saved.Shared, saved.Mine = list[i].sealed, list[i].Tools, list[i].Default, list[i].Shared, list[i].Mine
	} else {
		return saved, errServer
	}
	if slices.ContainsFunc(list, func(o outsideServer) bool { return o.ID != saved.ID && toolPrefix(o.Name) == toolPrefix(saved.Name) }) {
		return saved, plugin.ConflictError("Another server has that name")
	}
	if in.Token != "" {
		if saved.sealed, err = s.seal(saved.ID, in.Token); err != nil {
			return saved, err
		}
	}
	saved.Kept = saved.sealed != nil
	if _, err := s.listTools(ctx, a, saved, true); err != nil {
		return saved, unanswered(a, saved, err)
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if added {
			_, err := tx.ExecContext(ctx, "INSERT INTO mcp_servers(id,account_id,name,address,sealed,created_at) VALUES(?,?,?,?,?,?)",
				saved.ID, a.ID, saved.Name, saved.Address, saved.sealed, time.Now().UnixMilli())
			return err
		}
		return tx.QueryRowContext(ctx, "UPDATE mcp_servers SET name=?,address=?,sealed=? WHERE id=? AND account_id=? RETURNING id",
			saved.Name, saved.Address, saved.sealed, saved.ID, a.ID).Scan(&saved.ID)
	})
	if err != nil {
		return saved, missingServer(err)
	}
	s.publishServerChanged(ctx, a.ID, saved.ID, saved.Shared)
	return saved, nil
}

func missingServer(err error) error { return plugin.Missing(err, errServer.Error()) }

// unanswered refuses what needs a server that didn't answer.
func unanswered(a accounts.Account, o outsideServer, err error) error {
	slog.Info("MCP server did not answer", "account", a.ID, "server", o.ID, "error", err)
	return plugin.Refuse(http.StatusBadGateway, "Couldn't connect to the server. Check its address and token.")
}

func (s *service) removeServer(ctx context.Context, a accounts.Account, in byID) (plugin.None, error) {
	var shared bool
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "DELETE FROM mcp_servers WHERE id=? AND account_id=? RETURNING shared", in.ID, a.ID).Scan(&shared)
	})
	if err != nil {
		return plugin.None{}, missingServer(err)
	}
	s.publishServerChanged(ctx, a.ID, in.ID, shared)
	return plugin.None{}, nil
}

// publishServerChanged notifies every account when a shared server changes, else only its owner.
func (s *service) publishServerChanged(ctx context.Context, owner int64, id string, shared bool) {
	payload := changed{id}
	if !shared {
		serverChanged.Publish(s.Publish, owner, payload)
		return
	}
	recipients, err := s.Store.Accounts.AccessRecipients(ctx, 0, "*")
	if err != nil {
		serverChanged.Publish(s.Publish, owner, payload)
		return
	}
	for _, account := range recipients {
		serverChanged.Publish(s.Publish, account, payload)
	}
}

// bearer sends a server its token.
type bearer struct {
	http.RoundTripper
	token string
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.RoundTripper.RoundTrip(r)
}

// publicClient reaches servers outside Studio's network, over connections it keeps between calls.
var publicClient = remote.PublicMediaClient()

// connect opens a session with a server. Only administrators' servers reach addresses inside
// Studio's own network, and the token never follows a redirect to another host.
func (s *service) connect(ctx context.Context, a accounts.Account, o outsideServer) (*sdk.ClientSession, error) {
	client := &http.Client{Transport: publicClient.Transport, CheckRedirect: remote.FollowSameHost}
	// A shared server is an administrator's, which may be inside Studio's network.
	if a.Role == accounts.Administrator || o.Shared {
		client.Transport = http.DefaultTransport
	}
	if o.sealed != nil {
		aead, err := s.sealer()
		if err != nil {
			return nil, err
		}
		token, err := aead.Open(nil, nil, o.sealed, []byte(o.ID))
		if err != nil {
			return nil, err
		}
		client.Transport = bearer{client.Transport, string(token)}
	}
	return sdk.NewClient(&sdk.Implementation{Name: "studio", Title: "Studio", Version: s.Version}, nil).Connect(ctx,
		&sdk.StreamableClientTransport{Endpoint: o.Address, HTTPClient: client, MaxRetries: -1, DisableStandaloneSSE: true}, nil)
}

var notToolName = regexp.MustCompile(`[^a-z0-9]+`)

// toolPrefix starts the names of a server's tools, so they say whose they are and never meet
// Studio's own: Home Assistant's are home_assistant__….
func toolPrefix(name string) string {
	return strings.Trim(notToolName.ReplaceAllString(strings.ToLower(name), "_"), "_") + "__"
}

var notFunctionName = regexp.MustCompile(`[^a-zA-Z0-9_-]`)

// chatName is the name Chat offers a server's tool under.
func chatName(o outsideServer, tool string) string {
	name := toolPrefix(o.Name) + notFunctionName.ReplaceAllString(tool, "_")
	return name[:min(len(name), maxToolName)]
}

// toolsFor is how long a server's tool list serves Chat before it is read again.
const toolsFor = 5 * time.Minute

type toolList struct {
	tools []*sdk.Tool
	at    time.Time
}

// listTools are every tool a server offers: read afresh when fresh, as Settings and saving a server
// ask, else kept for toolsFor. A list is kept by server, address and token, so a changed server
// is read anew.
func (s *service) listTools(ctx context.Context, a accounts.Account, o outsideServer, fresh bool) ([]*sdk.Tool, error) {
	key := o.ID + "\n" + o.Address + "\n" + string(o.sealed)
	s.listMu.Lock()
	kept, ok := s.lists[key]
	s.listMu.Unlock()
	if ok && !fresh && time.Since(kept.at) < toolsFor {
		return kept.tools, nil
	}
	ctx, cancel := context.WithTimeout(ctx, listTime)
	defer cancel()
	session, err := s.connect(ctx, a, o)
	if err != nil {
		return nil, err
	}
	defer session.Close()
	var tools []*sdk.Tool
	for tool, err := range session.Tools(ctx, nil) {
		if err != nil {
			return nil, err
		}
		tools = append(tools, tool)
	}
	s.listMu.Lock()
	defer s.listMu.Unlock()
	if s.lists == nil {
		s.lists = map[string]toolList{}
	}
	maps.DeleteFunc(s.lists, func(_ string, l toolList) bool { return time.Since(l.at) >= toolsFor })
	s.lists[key] = toolList{tools, time.Now()}
	return tools, nil
}

// serverTools are a server's tools as Chat offers them.
func (s *service) serverTools(ctx context.Context, a accounts.Account, o outsideServer) (map[string]plugin.Tool, error) {
	listed, err := s.listTools(ctx, a, o, false)
	if err != nil {
		return nil, err
	}
	tools := map[string]plugin.Tool{}
	for _, tool := range listed {
		if o.Tools[tool.Name] == "off" {
			continue
		}
		name := chatName(o, tool.Name)
		if _, taken := tools[name]; taken {
			s.leftOut(o, tool.Name, name)
			continue
		}
		schema, err := json.Marshal(tool.InputSchema)
		if err != nil {
			return nil, err
		}
		// A tool not marked as only reading waits for the person, unless they always allow it.
		mutates := (tool.Annotations == nil || !tool.Annotations.ReadOnlyHint) && o.Tools[tool.Name] != "always"
		tools[name] = plugin.Tool{Title: tool.Title, Description: tool.Description, InputSchema: schema,
			Mutates: mutates, Call: s.outsideCall(o, tool.Name)}
	}
	return tools, nil
}

// leftOut logs a tool Chat isn't offered, as another has its name there, the first time it is.
func (s *service) leftOut(o outsideServer, tool, name string) {
	if _, logged := s.clashes.LoadOrStore(o.ID+"\n"+tool+"\n"+name, true); !logged {
		slog.Warn("MCP tool left out, as another has its name in Chat", "server", o.ID, "tool", tool, "name", name)
	}
}

// outsideCall runs a server's tool. Its reply reaches the model as plain text, so nothing in it
// reads as Studio's own jobs or media.
func (s *service) outsideCall(o outsideServer, name string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, arguments json.RawMessage) (any, error) {
		limited, cancel := context.WithTimeout(ctx, callTime)
		defer cancel()
		var result *sdk.CallToolResult
		session, err := s.connect(limited, a, o)
		if err == nil {
			defer session.Close()
			if len(arguments) == 0 {
				arguments = json.RawMessage("{}")
			}
			result, err = session.CallTool(limited, &sdk.CallToolParams{Name: name, Arguments: arguments})
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, plugin.ToolError{Message: o.Name + " took too long to answer"}
		}
		if err != nil {
			slog.Warn("MCP server call failed", "account", a.ID, "server", o.ID, "tool", name, "error", err)
			return nil, plugin.ToolError{Message: o.Name + " couldn't run this tool"}
		}
		text := resultText(result)
		if result.IsError {
			return nil, plugin.ToolError{Message: o.Name + ": " + wording.Truncate(text, 1000)}
		}
		// Pictures it returns reach a model that reads them, as Studio's own tools' do.
		var images []plugin.Image
		for _, content := range result.Content {
			if image, ok := content.(*sdk.ImageContent); ok && len(images) < maxToolImages {
				images = append(images, plugin.Image{MIME: image.MIMEType, Data: image.Data})
			}
		}
		if len(images) > 0 {
			return plugin.Images{Value: map[string]string{"result": text}, Images: images}, nil
		}
		return map[string]string{"result": text}, nil
	}
}

// resultText is a result's text, or its structured value when it has none.
func resultText(result *sdk.CallToolResult) string {
	var parts []string
	for _, content := range result.Content {
		switch c := content.(type) {
		case *sdk.TextContent:
			parts = append(parts, c.Text)
		case *sdk.EmbeddedResource:
			if c.Resource != nil && c.Resource.Text != "" {
				parts = append(parts, c.Resource.Text)
			}
		case *sdk.ResourceLink:
			parts = append(parts, c.URI)
		}
	}
	text := strings.Join(parts, "\n")
	if text == "" && result.StructuredContent != nil {
		raw, _ := json.Marshal(result.StructuredContent)
		text = string(raw)
	}
	if text == "" {
		return "The tool returned no text"
	}
	if short := wording.Truncate(text, maxToolText); len(short) < len(text) {
		return short + "\n… cut here, as the rest is too long"
	}
	return text
}

// chatTools are the tools of the account's servers among ids, and the names of those that didn't
// answer.
func (s *service) chatTools(ctx context.Context, a accounts.Account, ids []string) (map[string]plugin.Tool, []string, error) {
	list, err := s.outsideServers(ctx, a.ID)
	if err != nil {
		return nil, nil, err
	}
	list = slices.DeleteFunc(list, func(o outsideServer) bool { return !slices.Contains(ids, o.ID) })
	found := make([]map[string]plugin.Tool, len(list))
	var wg sync.WaitGroup
	for i, o := range list {
		wg.Go(func() {
			tools, err := s.serverTools(ctx, a, o)
			if err != nil {
				slog.Warn("MCP server did not answer", "account", a.ID, "server", o.ID, "error", err)
				return
			}
			found[i] = tools
		})
	}
	wg.Wait()
	tools, away := map[string]plugin.Tool{}, []string(nil)
	for i, o := range list {
		if found[i] == nil {
			away = append(away, o.Name)
		}
		for name, tool := range found[i] {
			if _, taken := tools[name]; taken {
				s.leftOut(o, tool.Title, name)
				continue
			}
			tools[name] = tool
		}
	}
	return tools, away, nil
}
