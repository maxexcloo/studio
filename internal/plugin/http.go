package plugin

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
)

func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func Problem(w http.ResponseWriter, status int, message string) {
	JSON(w, status, map[string]string{"error": message})
}

func Internal(w http.ResponseWriter, err error) {
	slog.Error("Studio plugin request", "error", err)
	Problem(w, http.StatusInternalServerError, "Studio could not complete the request")
}

func Decode(w http.ResponseWriter, r *http.Request, v any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || !errors.Is(d.Decode(new(any)), io.EOF) {
		Problem(w, http.StatusBadRequest, "Invalid JSON request")
		return false
	}
	return true
}
