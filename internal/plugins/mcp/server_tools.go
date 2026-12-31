package mcp

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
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
func (s *service) outsideServer(ctx context.Context, a accounts.Account, id string) (outsideServer, error) {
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
func (s *service) listServerTools(ctx context.Context, a accounts.Account, in byID) ([]serverTool, error) {
	o, err := s.outsideServer(ctx, a, in.ID)
	if err != nil {
		return nil, err
	}
	listed, err := s.listTools(ctx, a, o, true)
	if err != nil {
		return nil, unanswered(a, o, err)
	}
	tools := []serverTool{}
	for _, tool := range listed {
		changes := tool.Annotations == nil || !tool.Annotations.ReadOnlyHint
		tools = append(tools, serverTool{Name: tool.Name, Title: tool.Title, Description: tool.Description, Changes: changes})
	}
	return tools, nil
}

type toolChoices struct {
	byID
	Tools map[string]string `json:"tools"`
}

// chooseServerTools saves what the person chose for a server's tools: "off" keeps one from Chat,
// and "always" lets Chat call one that changes things without asking first.
func (s *service) chooseServerTools(ctx context.Context, a accounts.Account, in toolChoices) (outsideServer, error) {
	if len(in.Tools) > maxServerTools {
		return outsideServer{}, plugin.ToolError{Message: "Choose for fewer tools"}
	}
	for name, choice := range in.Tools {
		if name == "" || len(name) > maxAddress || choice != "off" && choice != "always" {
			return outsideServer{}, plugin.ToolError{Message: "Turn tools off or always allow them, by name"}
		}
	}
	if err := s.saveChoices(ctx, a, in.ID, in.Tools); err != nil {
		return outsideServer{}, missingServer(err)
	}
	o, err := s.outsideServer(ctx, a, in.ID)
	if err != nil {
		return o, err
	}
	s.publishServerChanged(ctx, a.ID, in.ID, o.Shared)
	return o, nil
}

// saveChoices keeps what the person chose for a server's tools.
func (s *service) saveChoices(ctx context.Context, a accounts.Account, id string, tools map[string]string) error {
	if tools == nil {
		tools = map[string]string{}
	}
	raw, err := json.Marshal(tools)
	if err != nil {
		return err
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "UPDATE mcp_servers SET tools=? WHERE id=? AND account_id=? RETURNING id", string(raw), id, a.ID).Scan(&id)
	})
}

// allowTool lets Chat call the tool it offers by name, among ids's servers, without asking first. One
// turned off that shares the name isn't the one offered, so it stays off.
func (s *service) allowTool(ctx context.Context, a accounts.Account, ids []string, name string) error {
	list, err := s.outsideServers(ctx, a.ID)
	if err != nil {
		return err
	}
	for _, o := range list {
		if !slices.Contains(ids, o.ID) || !strings.HasPrefix(name, toolPrefix(o.Name)) {
			continue
		}
		if !o.Mine {
			return accounts.ErrForbidden
		}
		listed, err := s.listTools(ctx, a, o, false)
		if err != nil {
			return err
		}
		for _, tool := range listed {
			if chatName(o, tool.Name) == name && o.Tools[tool.Name] != "off" {
				o.Tools[tool.Name] = "always"
				if err = s.saveChoices(ctx, a, o.ID, o.Tools); err == nil {
					s.publishServerChanged(ctx, a.ID, o.ID, o.Shared)
				}
				return err
			}
		}
	}
	return errServer
}

type serverDefault struct {
	byID
	Default bool `json:"default"`
}

// tickServer ticks a server for every new chat, or unticks it.
func (s *service) tickServer(ctx context.Context, a accounts.Account, in serverDefault) (outsideServer, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "UPDATE mcp_servers SET ticked=? WHERE id=? AND account_id=? RETURNING id", in.Default, in.ID, a.ID).Scan(&in.ID)
	})
	if err != nil {
		return outsideServer{}, missingServer(err)
	}
	serverChanged.Publish(s.Publish, a.ID, changed{in.ID})
	return s.outsideServer(ctx, a, in.ID)
}

type serverSharing struct {
	byID
	Shared bool `json:"shared"`
}

// shareServer offers an administrator's own server to everyone, or stops offering it.
func (s *service) shareServer(ctx context.Context, a accounts.Account, in serverSharing) (outsideServer, error) {
	if a.Role != accounts.Administrator {
		return outsideServer{}, plugin.Refuse(http.StatusForbidden, "Only an administrator offers a server to everyone")
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "UPDATE mcp_servers SET shared=? WHERE id=? AND account_id=? RETURNING id", in.Shared, in.ID, a.ID).Scan(&in.ID)
	})
	if err != nil {
		return outsideServer{}, missingServer(err)
	}
	s.publishServerChanged(ctx, a.ID, in.ID, true)
	return s.outsideServer(ctx, a, in.ID)
}
