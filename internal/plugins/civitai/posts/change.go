package posts

import (
	"context"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// abandoned is how long after it was asked for a post Civitai doesn't list was never made.
const abandoned = 10 * time.Minute

// standing is how a post stands on Civitai itself.
type standing int

const (
	// unseen is a post the key may not see: a draft, or one that is gone.
	unseen standing = iota
	there
	out
	gone
)

// look asks Civitai how a post stands.
func (s *Service) look(ctx context.Context, h holder, id int64) (standing, error) {
	calls, err := s.site.Procedures(h.key)
	if err != nil {
		return unseen, err
	}
	var post struct {
		ID          int64   `json:"id"`
		PublishedAt *string `json:"publishedAt"`
	}
	err = calls.Call(ctx, "GET", "post.get", map[string]any{"id": id}, &post)
	switch {
	case site.NotFound(err) && h.seesDrafts():
		return gone, nil
	case site.NotFound(err):
		return unseen, nil
	case err != nil:
		return unseen, err
	case post.PublishedAt != nil:
		return out, nil
	}
	return there, nil
}

func (s *Service) erase(ctx context.Context, h holder, id int64) error {
	calls, err := s.site.Procedures(h.key)
	if err != nil {
		return err
	}
	return calls.Call(ctx, "POST", "post.delete", map[string]any{"id": id}, nil)
}

// Refresh brings a post into line with Civitai, where it may have been published or deleted since, and looks
// again for one Studio is unsure of. A post that is gone is forgotten, and answered as failed.
func (s *Service) Refresh(ctx context.Context, a accounts.Account, in postRef) (Post, error) {
	p, err := s.post(ctx, a.ID, in.ID)
	if err != nil || p.State == sending || p.State == failed {
		return p, err
	}
	h, err := s.owner(ctx, a.ID, p, 0, "")
	if err != nil {
		return p, err
	}
	if p.State == unsure {
		return s.seek(ctx, a.ID, h, p)
	}
	stands, err := s.look(ctx, h, p.civitai)
	if err != nil {
		return p, plugin.Refuse(502, problem("look at a post", err))
	}
	return s.stand(ctx, a.ID, p, stands)
}

// stand records how Civitai says a post stands.
func (s *Service) stand(ctx context.Context, account int64, p Post, stands standing) (Post, error) {
	now := p.State
	switch stands {
	case gone:
		p.State, p.Problem, p.URL = failed, "This post isn't on Civitai any more", ""
		return p, s.forget(ctx, account, p.ID)
	case out:
		now = published
	case there:
		now = draft
	}
	if now == p.State {
		return p, nil
	}
	p.State, p.Problem = now, ""
	return s.keep(ctx, account, p)
}

// seek looks again for a post Studio is unsure of.
func (s *Service) seek(ctx context.Context, account int64, h holder, p Post) (Post, error) {
	if !h.seesDrafts() {
		return p, plugin.ConflictError(narrowProblem)
	}
	found, err := s.find(ctx, h, p.uploads, 1)
	late := time.Since(time.UnixMilli(p.CreatedAt)) > abandoned
	switch {
	case found.ID > 0 && found.ImageCount >= len(p.uploads):
		p.civitai, p.State, p.Problem = found.ID, draft, ""
	case err != nil:
		return p, plugin.Refuse(502, problem("look for a post", err))
	case !late:
		return p, plugin.ConflictError("The draft isn't on Civitai yet. Check again in ten minutes")
	case found.ID > 0:
		p.civitai = found.ID
		p = s.withdraw(ctx, h, p)
	default:
		p.State, p.Problem = failed, "The draft was never made. Nothing is on Civitai"
	}
	return s.keep(ctx, account, p)
}

// PublishDraft makes a draft public on Civitai.
func (s *Service) PublishDraft(ctx context.Context, a accounts.Account, in postRef) (Post, error) {
	p, err := s.post(ctx, a.ID, in.ID)
	if err != nil || p.State == published {
		return p, err
	}
	if p.State != draft {
		return p, plugin.ConflictError("Only a draft can be published")
	}
	h, err := s.owner(ctx, a.ID, p, mediaWrite, noWrite)
	if err != nil {
		return p, err
	}
	calls, err := s.site.Procedures(h.key)
	if err != nil {
		return p, err
	}
	if err := calls.Call(ctx, "POST", "post.update", map[string]any{"id": p.civitai, "publishedAt": time.Now().UTC()}, nil); err != nil {
		// It may have been published there already, or just now without an answer.
		stands, lookErr := s.look(ctx, h, p.civitai)
		if lookErr == nil && (stands == out || stands == gone) {
			return s.stand(ctx, a.ID, p, stands)
		}
		return p, plugin.Refuse(502, problem("publish a post", err))
	}
	return s.stand(ctx, a.ID, p, out)
}

// Delete deletes a draft from Civitai, and forgets a post that failed or that Studio is unsure of. A published
// post has people's reactions and comments, so it is deleted there.
func (s *Service) Delete(ctx context.Context, a accounts.Account, in postRef) (plugin.None, error) {
	p, err := s.post(ctx, a.ID, in.ID)
	if err != nil {
		return plugin.None{}, err
	}
	switch p.State {
	case sending:
		return plugin.None{}, plugin.ConflictError("This post is still on its way to Civitai")
	case published:
		return plugin.None{}, plugin.ConflictError("This post is published. Delete it on Civitai")
	case failed, unsure:
		return plugin.None{}, s.forget(ctx, a.ID, p.ID)
	}
	h, err := s.owner(ctx, a.ID, p, mediaDelete, noDelete)
	if err != nil {
		return plugin.None{}, err
	}
	stands, err := s.look(ctx, h, p.civitai)
	if err != nil {
		return plugin.None{}, plugin.Refuse(502, problem("look at a post", err))
	}
	if stands == gone || stands == out {
		if _, err := s.stand(ctx, a.ID, p, stands); err != nil || stands == gone {
			return plugin.None{}, err
		}
		return plugin.None{}, plugin.ConflictError("This post was published on Civitai since. Delete it there")
	}
	if err := s.erase(ctx, h, p.civitai); err != nil {
		// The answer may have been lost, or the post deleted there meanwhile. A key that can't look goes by the 401
		// Civitai gives for a post that isn't the account's, as this one is unless it is gone.
		stands, lookErr := s.look(ctx, h, p.civitai)
		missing := lookErr == nil && stands == gone
		if upstream, ok := errors.AsType[*remote.Error](err); ok && !h.seesDrafts() && h.scope >= 0 {
			missing = upstream.Status == 401
		}
		if !missing {
			return plugin.None{}, plugin.Refuse(502, problem("delete a post", err))
		}
	}
	return plugin.None{}, s.forget(ctx, a.ID, p.ID)
}
