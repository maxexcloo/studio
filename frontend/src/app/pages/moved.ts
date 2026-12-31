/** Where an address Studio no longer uses opens now, with its query: Audio's gallery and items are on Videos. */
export const moved = (to: string) => {
  const [, item = "", query = ""] = /^\/audio(\/[^/?]+)?\/?(\?.*)?$/.exec(to) ?? [];
  if (!/^\/audio([/?]|$)/.test(to)) return to;
  return item ? `/videos${item}${query}` : `/videos?output=audio${query.replace("?", "&")}`;
};

// Before anything reads the address Studio opens at.
const { pathname, search } = location;
if (moved(pathname) !== pathname) history.replaceState(history.state, "", moved(pathname + search));
