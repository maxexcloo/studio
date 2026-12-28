# Security

Report a vulnerability privately through [GitHub's security advisories](https://github.com/maxexcloo/studio/security/advisories/new), not in a public issue. For anything else that goes wrong, see [`docs/troubleshooting.md`](docs/troubleshooting.md).

## Trust Model

Studio is built for one person or a small group who trust their administrators, on a network they control. It does not serve HTTPS itself: put any Studio reached from another computer behind an HTTPS reverse proxy and set `server.public-url`.

**Who Studio Trusts**

- **The host.** Whoever can read the data folder (`studio.sqlite` and the media beside it) or Studio's environment can read everything. The secrets Studio is given come only from environment variables (its default `STUDIO_*` variables or the ones named in `studio.yaml`); the keys it makes for itself (for Civitai API keys and push notifications) stay in the data folder, as do, encrypted, the keys and tokens people give it in the app.
- **Administrators.** They change Studio's settings, manage every account and its gallery, open Radiance's built-in dashboard through `/admin/radiance/` (proxied with Studio's configured Radiance key), and restart or update Studio. Other accounts see their own gallery and what their group allows.
- **Radiance and studio-agent.** Studio sends prompts and media to Radiance, and lets administrators manage model files through studio-agent, with the keys set for each. Run both where only Studio reaches them.
- **The identity provider,** with single sign-on, for who a person is; `auth.admin-subject` or `auth.admin-group` name who becomes the first administrator.

**Sign-In**

- `single-user`: no sign-in. Studio answers only requests from the computer it runs on, and anyone using that computer is its administrator.
- `local`: usernames and passwords, stored as bcrypt hashes. The first visit sets up the administrator, so set it up before exposing Studio, or make it with `studio create-admin`. Wrong passwords are checked one at a time and each waits a second. Changing a password or username needs the current password, and a changed password ends the account's other sessions.
- `oidc`: single sign-on only, unless `auth.password-sign-in` lets an administrator made with `studio create-admin` sign in with a password while the provider is out.
- A session is a random cookie (`HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS) kept only as a hash. It lasts until the person signs out, there or from Settings › Account on another device, or an administrator changes or disables the account; Studio never expires one itself, though a browser drops the cookie once it goes unused for 400 days; an account keeps its 50 most recently used sessions, and a sign-in past that ends the one used longest ago. Requests that change anything must come from Studio's own origin.
- The native app signs in with a password or single sign-on and gets the same kind of session, which it keeps in the device's keychain and sends as a bearer token, or as the session cookie to open Studio's own pages inside it. Single sign-on runs in the system's browser sheet and always returns to the app's own `com.excloo.studio` address, whichever Studio it is, with a code that works once, for a minute, and only with the PKCE proof the app started with. In `single-user` mode the app signs in without a password, but only on the computer Studio runs on.

**Links & Tokens**

- An MCP token acts as its account. Studio checks it against a hash and keeps a copy encrypted with the MCP signing key, which only its own account can see again; rotating or revoking a token stops the old one at once.
- A Civitai API key a person sets in Settings › Connections acts as their Civitai account. Studio keeps it encrypted with a key file in its data directory, uses it only to sync that person's Civitai collections and read comments for them, and never shows it again; Disconnect removes it.
- An outside MCP server a person adds in Settings › Chat is called with the token they give it, which Studio keeps encrypted with the MCP signing key and never shows again. Chat asks before it calls an outside tool that may change something, unless the person always allows that tool. Only servers added by an administrator may be at addresses inside Studio's own network, and one an administrator offers to everyone is called with its token for every account.
- Notifications go through the browser maker's push service, encrypted so only that browser reads them. Those to the native app go through Apple, signed with the push key named by `plugins.push.apns-key-env`; Apple can read their title, text, link and badge count, such as a chat's title, but Studio sends it no picture, prompt or sign-in token. A device's notifications end when its session does.
- The links MCP returns and the public links of the Shares plugin open without sign-in for whoever holds them. An MCP link to an item lasts as long as its token and the item, one to export or upload 15 minutes, and one to a run's results a week; a shared link lasts until it is revoked, its item or chat is deleted or its account is disabled. A chat is public only once its owner chooses Share: its page shows the title and messages it had then, with the pictures and videos attached to them or made in them, and leaves out the account, file names, reasoning, tool calls and other versions. Shared pages ask search engines not to index them.
