package agent

import (
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// maxHeader bounds the safetensors header read; tensor tables of large models stay well under it.
const maxHeader = 100 << 20

// header answers a safetensors file's own metadata (its header's __metadata__), empty for any
// other file or a header without it.
func (s *Server) header(w http.ResponseWriter, r *http.Request) {
	directory, name := r.PathValue("directory"), r.PathValue("name")
	if err := checkListed(directory, name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	s.mu.Lock()
	busy := s.busy(directory, name)
	s.mu.Unlock()
	if busy {
		problem(w, http.StatusConflict, "The file is still downloading")
		return
	}
	f, ok := s.locate(w, directory, r.URL.Query().Get("modelDir"), name)
	if !ok {
		return
	}
	metadata := map[string]string{}
	if strings.HasSuffix(name, ".safetensors") {
		file, err := f.root.Open(name)
		if err != nil {
			problem(w, http.StatusInternalServerError, "Could not read the file")
			return
		}
		defer file.Close()
		metadata = headerMetadata(file)
	}
	reply(w, http.StatusOK, metadata)
}

// headerMetadata reads a safetensors header's __metadata__: an 8-byte little-endian length, then
// that much JSON. Anything unreadable reads as none.
func headerMetadata(r io.Reader) map[string]string {
	var size uint64
	if binary.Read(r, binary.LittleEndian, &size) != nil || size > maxHeader {
		return map[string]string{}
	}
	var header struct {
		Metadata map[string]string `json:"__metadata__"`
	}
	if json.NewDecoder(io.LimitReader(r, int64(size))).Decode(&header) != nil || header.Metadata == nil {
		return map[string]string{}
	}
	return header.Metadata
}
