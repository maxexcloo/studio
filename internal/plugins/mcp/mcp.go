package mcp

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

//go:embed migrations/*.sql
var schema embed.FS

type Plugin struct{}
type service struct {
	plugin.Services
	key    []byte
	router http.Handler
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		SigningEnv string `yaml:"signing-key-env"`
	}
	if err := plugin.Settings(settings, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	key, err := plugin.Env("signing-key-env", cfg.SigningEnv)
	if err != nil {
		return plugin.Contribution{}, err
	}
	if len(key) < 32 {
		return plugin.Contribution{}, errors.New("the MCP signing key must have at least 32 bytes")
	}
	if deps.PublicURL == "" || deps.Media == nil || deps.Queue == nil {
		return plugin.Contribution{}, errors.New("MCP requires a public URL, media and the queue")
	}
	s := &service{Services: deps, key: []byte(key)}
	files, _ := fs.Sub(schema, "migrations")
	return plugin.Contribution{
		Migrations: files, Init: s.init, Events: []string{"token.changed"},
		Tools: map[string]plugin.Tool{"upload_link": {MCPOnly: true, Description: "Issue a single-use link to upload a file into your Studio gallery.", InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false}`), Call: s.uploadLink}},
		Mounts: []plugin.Mount{
			{Pattern: "/mcp", Methods: []string{"POST"}, Handler: s.authenticate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { s.router.ServeHTTP(w, r) }))},
			{Pattern: "GET /mcp/media/{id}/{kind}", Handler: http.HandlerFunc(s.asset)},
			{Pattern: "GET /mcp/export", Handler: http.HandlerFunc(s.export)},
			{Pattern: "POST /mcp/upload", Handler: http.HandlerFunc(s.upload)},
		},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/tokens", Handler: s.tokens}, {Method: "POST", Path: "/tokens", Handler: s.tokens},
			{Method: "DELETE", Path: "/tokens/{id}", Handler: s.tokens},
		},
	}, nil
}

func (s *service) init(context.Context) error {
	server := sdk.NewServer(&sdk.Implementation{Name: "studio", Title: "Studio", Version: "1.0.0"}, nil)
	for _, name := range slices.Sorted(maps.Keys(s.Tools)) {
		tool := s.Tools[name]
		server.AddTool(&sdk.Tool{Name: name, Description: tool.Description, InputSchema: tool.InputSchema},
			func(ctx context.Context, request *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
				p, ok := ctx.Value(authKey{}).(principal)
				if !ok {
					return toolError("Studio MCP bearer token required"), nil
				}
				value, err := tool.Call(ctx, p.account, request.Params.Arguments)
				if err != nil {
					if errors.Is(err, queue.ErrDailyLimit) || errors.Is(err, queue.ErrInvalidJob) || errors.Is(err, store.ErrModelAccess) || errors.Is(err, store.ErrForbidden) || errors.Is(err, plugin.ErrToolArguments) {
						return toolError(err.Error()), nil
					}
					return toolError("Studio could not complete this tool"), nil
				}
				result, err := s.result(ctx, value)
				if err != nil {
					return toolError("Studio could not encode the result"), nil
				}
				display, err := json.Marshal(result)
				if err != nil {
					return toolError("Studio could not encode the result"), nil
				}
				return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: string(display)}}}, nil
			})
	}
	s.router = sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server }, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	return nil
}

func toolError(message string) *sdk.CallToolResult {
	return &sdk.CallToolResult{IsError: true, Content: []sdk.Content{&sdk.TextContent{Text: message}}}
}
