package mcp

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// maxServerTools bounds the choices one server keeps.
const maxServerTools = 500

// serverTool is one of a server's tools as Settings lists it.
type serverTool struct {
	Name        string `json:"name"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	// Changes says the server doesn't mark the tool as only reading.
	Changes bool `json:"changes"`
}

// outsideServer is the account's server the path names.
func (s *service) outsideServer(ctx context.Context, a store.Account, id string) (outsideServer, error) {
	list, err := s.outsideServers(ctx, a.ID)
	if err != nil {
		return outsideServer{}, err
	}
	if i := slices.IndexFunc(list, func(o outsideServer) bool { return o.ID == id }); i >= 0 {
		return list[i], nil
	}
	return outsideServer{}, errServer
}

// listServerTools reads every tool a server offers, those turned off included, so Settings shows
// whether it answers and what it can do.
func (s *service) listServerTools(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	o, err := s.outsideServer(ctx, a, r.PathValue("id"))
	if errors.Is(err, errServer) {
		plugin.Problem(w, 404, err.Error())
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(ctx, listTime)
	defer cancel()
	tools := []serverTool{}
	session, err := s.connect(ctx, a, o)
	if err == nil {
		defer session.Close()
		for tool, failed := range session.Tools(ctx, nil) {
			if err = failed; err != nil {
				break
			}
			changes := tool.Annotations == nil || !tool.Annotations.ReadOnlyHint
			tools = append(tools, serverTool{Name: tool.Name, Title: tool.Title, Description: tool.Description, Changes: changes})
		}
	}
	if err != nil {
		slog.Info("MCP server did not answer", "account", a.ID, "server", o.ID, "error", err)
		plugin.Problem(w, 502, "Couldn't connect to the server. Check its address and token.")
		return
	}
	plugin.JSON(w, 200, tools)
}

// chooseServerTools saves what the person chose for a server's tools: "off" keeps one from Chat.
func (s *service) chooseServerTools(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var form struct {
		Tools map[string]string `json:"tools"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if len(form.Tools) > maxServerTools {
		plugin.Problem(w, 400, "Choose for fewer tools")
		return
	}
	for name, choice := range form.Tools {
		if name == "" || len(name) > maxAddress || choice != "off" {
			plugin.Problem(w, 400, "Turn tools off by name")
			return
		}
	}
	if form.Tools == nil {
		form.Tools = map[string]string{}
	}
	raw, err := json.Marshal(form.Tools)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	id := r.PathValue("id")
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "UPDATE mcp_servers SET tools=? WHERE id=? AND account_id=? RETURNING id", string(raw), id, a.ID).Scan(&id)
	})
	if errors.Is(err, sql.ErrNoRows) {
		plugin.Problem(w, 404, errServer.Error())
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "server.changed", map[string]string{"id": id})
	o, err := s.outsideServer(ctx, a, id)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, o)
}
