package plugin

import (
	"context"
	"net/http"
	"reflect"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Handler serves a route and carries the wire types cmd/studiocontract generates the browser's
// client from.
type Handler struct {
	Serve func(http.ResponseWriter, *http.Request, accounts.Account)
	// In and Out are the request and response. In's fields say where each comes from, as in Handle.
	In, Out reflect.Type
	// Media is the response's form: json, binary, html, redirect, event-stream or json-rpc.
	Media string
}

// Raw is a handler that reads its request or writes its response itself, as one for a file or page
// does. In and Out only describe them, so a JSON route uses Handle where it can.
func Raw[In, Out any](media string, serve func(http.ResponseWriter, *http.Request, accounts.Account)) Handler {
	return Handler{Serve: serve, In: reflect.TypeFor[In](), Out: reflect.TypeFor[Out](), Media: media}
}

// Public is Raw for a handler that needs no account.
func Public[In, Out any](media string, serve http.HandlerFunc) Handler {
	return Raw[In, Out](media, func(w http.ResponseWriter, r *http.Request, _ accounts.Account) { serve(w, r) })
}

// File is a request or response of raw bytes. A request with other fields embeds it.
type File struct{}

// TypeScript is the browser's type for it.
func (File) TypeScript() string { return "Blob" }

// Form is a multipart form request.
type Form struct{}

// TypeScript is the browser's type for it.
func (Form) TypeScript() string { return "FormData" }

// EventStream is the answer of a stream of Studio's events.
type EventStream struct{}

// TypeScript is the browser's type for it.
func (EventStream) TypeScript() string { return "StudioEvent" }

type sessionKey struct{}

// WithSession notes the session a request came with, by its token's hash.
func WithSession(ctx context.Context, key string) context.Context {
	return context.WithValue(ctx, sessionKey{}, key)
}

// Session is the token hash of the session a request came with, or empty without one.
func Session(ctx context.Context) string {
	key, _ := ctx.Value(sessionKey{}).(string)
	return key
}
