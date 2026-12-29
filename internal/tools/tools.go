// Package tools is Studio's own tools, which Chat and MCP offer beside the plugins' tools.
package tools

import (
	"context"
	"fmt"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type services struct{ plugin.Services }

func (s services) enabled(id string) bool { return s.Enabled != nil && s.Enabled(id) }

// Studio is every core tool, built on the services plugins receive.
func Studio(s plugin.Services) map[string]plugin.Tool {
	core := services{s}
	tools := map[string]plugin.Tool{}
	for _, group := range []map[string]plugin.Tool{core.generationTools(), core.galleryTools(), core.queueTools(), core.accountTools(), core.adminTools()} {
		maps.Copy(tools, group)
	}
	return tools
}

// MaskModel is the image model a masked edit of an item runs on: the account's edit model where it
// takes a mask, else the item's own, else the one Studio would pick among those that do.
func MaskModel(ctx context.Context, s plugin.Services, a store.Account, item store.Media) (string, error) {
	core := services{s}
	entries, err := core.catalogue(ctx, a, "image")
	if err != nil {
		return "", err
	}
	withheld, err := s.Store.Withheld(ctx, "models")
	if err != nil {
		return "", err
	}
	entries = slices.DeleteFunc(entries, func(m modelEntry) bool { return !m.Capabilities.Inpaint || withheld[m.ID] })
	edit, err := ResolveModel(ctx, s, a, RoleEdit, "")
	if err != nil {
		return "", err
	}
	for _, own := range []string{edit.Model, item.Model} {
		if own != "" && slices.ContainsFunc(entries, func(m modelEntry) bool { return m.ID == own }) {
			return own, nil
		}
	}
	proven, err := s.Store.Proven(ctx, "image")
	if err != nil {
		return "", err
	}
	if model, ok := firstFit(entries, proven); ok {
		return model, nil
	}
	return "", plugin.ToolError{Message: "No model here edits only part of an image"}
}

func invalid(reason string) error { return fmt.Errorf("%w: %s", plugin.ErrToolArguments, reason) }
