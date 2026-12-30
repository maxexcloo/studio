package generate

// UnderWay is the batch a conversation's reply is writing, if any, by when it has queued all it will.
func (s *Service) UnderWay(conversation string) (worked <-chan struct{}, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[conversation]
	if !ok {
		return nil, false
	}
	return b.worked, true
}
