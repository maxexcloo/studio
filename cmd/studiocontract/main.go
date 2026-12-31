// Command studiocontract generates the browser's wire types from the types of Studio's routes and events.
package main

//go:generate go run . -root ../..

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func main() {
	root := flag.String("root", ".", "Studio source directory")
	check := flag.Bool("check", false, "verify the generated file")
	flag.Parse()
	if err := generate(*root, *check); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func generate(root string, check bool) error {
	parts, err := parts()
	if err != nil {
		return err
	}
	browser, err := typeScript(routes(parts), tools(parts))
	if err != nil {
		return err
	}
	return output(filepath.Join(root, "frontend", "src", "api", "types.gen.ts"), browser, check)
}

// output writes the generated file, or checks that it is up to date.
func output(path string, content []byte, check bool) error {
	if !check {
		return os.WriteFile(path, content, 0o644)
	}
	if old, err := os.ReadFile(path); err != nil || !bytes.Equal(old, content) {
		return fmt.Errorf("%s is out of date. Run go generate ./cmd/studiocontract", filepath.Base(path))
	}
	return nil
}

func typeScript(routes []route, tools map[string][]string) ([]byte, error) {
	w := &wire{named: map[string]string{}, from: map[string]reflect.Type{}}
	// The service worker reads it from a push message, not a route.
	w.typeScript(reflect.TypeFor[push.Notification](), false)
	var out bytes.Buffer
	out.WriteString(preamble)
	out.WriteString("export interface StudioRoutes {\n")
	var missing []error
	for _, r := range routes {
		missing = append(missing, w.route(&out, r))
	}
	if err := errors.Join(missing...); err != nil {
		return nil, err
	}
	out.WriteString("}\n\nexport interface StudioEventMap {\n")
	names, payloads := events.Kinds()
	for _, name := range names {
		fmt.Fprintf(&out, "  %q: %s;\n", name, w.typeScript(payloads[name], false))
	}
	// EventSource hears only the event names it registers, so the client needs them as values.
	out.WriteString("}\n\nexport const STUDIO_EVENT_NAMES = [\n")
	for _, name := range names {
		fmt.Fprintf(&out, "  %q,\n", name)
	}
	out.WriteString("] as const satisfies readonly StudioEventName[];\n")
	// So a plugin that doesn't say how each of its tools reads in a chat fails to compile.
	out.WriteString("\n/** The tools each plugin gives the assistant, by its ID. */\nexport interface PluginTools {\n")
	for _, id := range slices.Sorted(maps.Keys(tools)) {
		fmt.Fprintf(&out, "  %q: %q", id, tools[id][0])
		for _, name := range tools[id][1:] {
			fmt.Fprintf(&out, " | %q", name)
		}
		out.WriteString(";\n")
	}
	out.WriteString("}\n")
	out.WriteString(accessors)
	for _, limit := range limits {
		value, err := json.Marshal(limit.value)
		if err != nil {
			return nil, err
		}
		// A list keeps its values as types.
		if reflect.TypeOf(limit.value).Kind() == reflect.Slice {
			value = append(value, " as const"...)
		}
		fmt.Fprintf(&out, "\nexport const %s = %s;\n", limit.name, value)
	}
	for _, name := range slices.Sorted(maps.Keys(w.named)) {
		fmt.Fprintf(&out, "\nexport type %s = %s;\n", name, w.named[name])
	}
	return out.Bytes(), nil
}

// route is a route by one method.
type route struct {
	method, path string
	plugin.Handler
}

// parts are what a Studio with every plugin on registers, without starting it.
func parts() (map[string]plugin.Contribution, error) {
	os.Setenv("STUDIO_CONTRACT_KEY", strings.Repeat("k", 32))
	registered := maps.Clone(plugins.All)
	configs := map[string]config.Plugin{}
	for id := range registered {
		configs[id] = config.Plugin{Enabled: true, Settings: map[string]any{}}
	}
	for _, s := range config.Settings(plugin.SettingTypes(registered)) {
		id, key, _ := strings.Cut(strings.TrimPrefix(s.Key, "plugins."), ".")
		if cfg, ok := configs[id]; ok && key != "enabled" && !strings.Contains(key, ".") {
			switch {
			case strings.HasSuffix(key, "-env"):
				cfg.Settings[key] = "STUDIO_CONTRACT_KEY"
			case s.Default != nil:
				cfg.Settings[key] = s.Default
			}
		}
	}
	configs["cloud"].Settings["url"], configs["reddit"].Settings["redlib-url"] = "http://localhost", "http://localhost"
	registered["assistant"] = assistant.Plugin{}
	registered["library"] = library.Plugin{}
	return plugin.Check(registered, configs, plugin.Services{})
}

// tools names the tools of each plugin that has any.
func tools(parts map[string]plugin.Contribution) map[string][]string {
	names := map[string][]string{}
	for id := range plugins.All {
		if of := slices.Sorted(maps.Keys(parts[id].Tools)); len(of) > 0 {
			names[id] = of
		}
	}
	return names
}

// routes lists what those parts serve.
func routes(parts map[string]plugin.Contribution) []route {
	var list []route
	for _, r := range (httpapi.API{Settings: &appsettings.Settings{}, Radiance: radiance.New("http://localhost", ""), Plugins: parts}).Routes() {
		method, path, _ := strings.Cut(r.Pattern, " ")
		if path != "" {
			list = append(list, route{method, path, r.Handler})
		}
		for _, method := range r.Methods {
			list = append(list, route{method, r.Pattern, r.Handler})
		}
	}
	slices.SortFunc(list, func(a, b route) int {
		return cmp.Or(strings.Compare(a.method, b.method), strings.Compare(a.path, b.path))
	})
	return list
}

var pathValue = regexp.MustCompile(`\{([^{}.]+)[^{}]*\}`)

func (w *wire) route(out *bytes.Buffer, r route) error {
	pattern := r.method + " " + r.path
	if r.In == nil || r.Out == nil {
		return fmt.Errorf("%s doesn't say what it takes and answers", pattern)
	}
	params, query, headers := map[string]string{}, map[string]string{}, map[string]string{}
	for _, match := range pathValue.FindAllStringSubmatch(r.path, -1) {
		params[match[1]] = "string"
	}
	request := "void"
	if w.address(r.In, query, headers) {
		request = w.typeScript(r.In, true)
	}
	response := "void"
	if r.Out != reflect.TypeFor[plugin.None]() {
		response = w.typeScript(r.Out, false)
	}
	fmt.Fprintf(out, "  %q: {\n    params: %s;\n    query: %s;\n    headers: %s;\n    request: %s;\n    response: %s;\n    transport: %q;\n  };\n",
		pattern, object(params), object(query), object(headers), request, response, r.Media)
	return nil
}

// address notes what an input takes from the address and headers, as plugin.Handle does, and reports
// whether any of it is the body.
func (w *wire) address(in reflect.Type, query, headers map[string]string) bool {
	body := in.Implements(reflect.TypeFor[typed]())
	if in.Kind() != reflect.Struct {
		return true
	}
	for f := range in.Fields() {
		value := "string"
		if f.Type.Kind() == reflect.Slice {
			value = "string | string[]"
		}
		if name := f.Tag.Get("query"); name != "" {
			query[name+"?"] = value
		}
		if name := f.Tag.Get("header"); name != "" {
			headers[name+"?"] = value
		}
		switch {
		case f.Tag.Get("json") == "-":
		case f.Anonymous && f.Type.Kind() == reflect.Struct:
			body = w.address(f.Type, query, headers) || body
		default:
			body = true
		}
	}
	return body
}

// limits are what the browser shares of Studio's bounds, choices and defaults, by their TypeScript names.
var limits = []struct {
	name  string
	value any
}{
	{"IMAGE_ASPECTS", capability.ImageAspects},
	{"VIDEO_ASPECTS", capability.VideoAspects},
	{"IMAGE_TIERS", capability.ImageTiers},
	{"STANDARD_PIXELS", capability.StandardPixels},
	{"DRAFT_THRESHOLD", capability.DraftThreshold},
	{"IMPORTED_ORIGINS", provenance.ImportedOrigins},
	{"UPLOADED_ORIGINS", provenance.UploadedOrigins},
	{"GALLERY_LENGTHS", listing.GalleryLengths},
	{"MAX_IMAGE_COUNT", settings.MaxImageCount},
	{"MAX_ACCOUNT_NAME", accounts.MaxAccountName},
	{"MAX_SUBJECT", accounts.MaxSubject},
	{"MAX_GROUP_NAME", accounts.MaxGroupName},
	{"MAX_CHAT_INSTRUCTIONS", settings.MaxChatInstructions},
	{"DEFAULT_ENHANCE", settings.DefaultEnhance},
	{"DEFAULT_ADD_ONS", settings.DefaultAddOns},
	{"MAX_USERNAME", auth.MaxUsername},
	{"MAX_ENTRY_ID", records.MaxEntryID},
	{"MAX_ENTRY_NAME", records.MaxEntryName},
	{"MAX_ENTRY_DESCRIPTION", records.MaxEntryDescription},
	{"MAX_LINK", records.MaxLink},
	{"MAX_SERVER_NAME", mcp.MaxServerName},
	{"MAX_TOKEN_NAME", mcp.MaxTokenName},
}

const preamble = `// Code generated by go generate ./cmd/studiocontract. DO NOT EDIT.

export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };
/** The code "other-account" comes with the account now signed in, for a page that is another's. */
export type StudioProblem = { error: string; field?: string; code?: "other-account"; account?: number };
export type StudioRPCRequest = { id?: string | number | null; jsonrpc: "2.0"; method: string; params?: JSONValue };
export type StudioRPCResponse = { id?: string | number | null; jsonrpc: "2.0" } & (
  | { result: JSONValue }
  | { error: { code: number; data?: JSONValue; message: string } }
);

`

const accessors = `
export type StudioRoute = keyof StudioRoutes;
export type StudioRequest<R extends StudioRoute> = StudioRoutes[R]["request"];
export type StudioResponse<R extends StudioRoute> = StudioRoutes[R]["response"];
export type StudioEventName = keyof StudioEventMap;
export type StudioEvent = { [K in StudioEventName]: { type: K; payload: StudioEventMap[K] } }[StudioEventName];
`
