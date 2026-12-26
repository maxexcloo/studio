package plugin

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"reflect"
	"strconv"

	"github.com/maxexcloo/studio/internal/store"
)

// Call is a feature's action, which its route serves through Handle and its tools call directly.
type Call[In, Out any] = func(context.Context, store.Account, In) (Out, error)

// None is the input of a call that takes none, and the output of one with nothing to say: a route
// answers it 204 and a tool {"ok":true}.
type None struct{}

func (None) MarshalJSON() ([]byte, error) { return []byte(`{"ok":true}`), nil }

// Handle serves a call as a route, answering 200 with its output as JSON. The call's input takes a
// field tagged path from the route's path, one tagged query from the address's query, both tagged
// json:"-", and the others from the JSON body.
func Handle[In, Out any](call Call[In, Out]) func(http.ResponseWriter, *http.Request, store.Account) {
	return HandleStatus(http.StatusOK, call)
}

// HandleStatus is Handle for a call that answers another status, such as 202 for one that queues work.
func HandleStatus[In, Out any](status int, call Call[In, Out]) func(http.ResponseWriter, *http.Request, store.Account) {
	return func(w http.ResponseWriter, r *http.Request, a store.Account) {
		var in In
		if hasBody(reflect.TypeFor[In]()) && !DecodeLimit(w, r, &in, 1<<20) {
			return
		}
		if err := bind(reflect.ValueOf(&in).Elem(), r); err != nil {
			Respond(w, err, "")
			return
		}
		out, err := call(r.Context(), a, in)
		if !Respond(w, err, "Not found") {
			return
		}
		if _, none := any(out).(None); none {
			if status == http.StatusOK {
				status = http.StatusNoContent
			}
			w.WriteHeader(status)
			return
		}
		JSON(w, status, out)
	}
}

// hasBody reports whether an input takes any field from the request's body.
func hasBody(t reflect.Type) bool {
	if t.Kind() != reflect.Struct {
		return true
	}
	for f := range t.Fields() {
		if f.Tag.Get("json") != "-" && (!f.Anonymous || hasBody(f.Type)) {
			return true
		}
	}
	return false
}

// bind fills an input's path and query fields.
func bind(in reflect.Value, r *http.Request) error {
	if in.Kind() != reflect.Struct {
		return nil
	}
	query := r.URL.Query()
	for f, v := range in.Fields() {
		if f.Anonymous {
			if err := bind(v, r); err != nil {
				return err
			}
			continue
		}
		if name := f.Tag.Get("path"); name != "" {
			if v.Kind() == reflect.Int64 {
				id, err := strconv.ParseInt(r.PathValue(name), 10, 64)
				if err != nil || id < 1 {
					return ToolError{Message: "Invalid " + f.Tag.Get("label") + " ID"}
				}
				v.SetInt(id)
				continue
			}
			v.SetString(r.PathValue(name))
		}
		if name := f.Tag.Get("query"); name != "" {
			if v.Kind() == reflect.Slice {
				v.Set(reflect.ValueOf(query[name]))
				continue
			}
			v.SetString(query.Get(name))
		}
	}
	return nil
}

// ToolError is a refusal a route or tool reports to its caller in Studio's own words.
type ToolError struct {
	Message string
	// Status is what a route answers, 400 when unset.
	Status int
}

func (e ToolError) Error() string { return e.Message }

// failure is work that failed outside the caller's control, which a route answers with its status
// and words and a tool as Studio's own failure.
type failure struct {
	status  int
	message string
}

func (e failure) Error() string { return e.message }

// Refuse is an error a route answers with a status and message.
func Refuse(status int, message string) error {
	if status < 500 {
		return ToolError{Message: message, Status: status}
	}
	return failure{status, message}
}

// Missing names the record an error says is missing.
func Missing(err error, message string) error {
	if errors.Is(err, sql.ErrNoRows) {
		return Refuse(http.StatusNotFound, message)
	}
	return err
}
