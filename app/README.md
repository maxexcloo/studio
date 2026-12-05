# Studio App

Studio's Expo Router app: native controls on iPhone and a shadcn (Base UI) web app that the Go binary embeds. Screens, routes and state are shared. Only the primitives in `src/ui` split into `.ios.tsx` and `.web.tsx`, behind the contracts in `src/ui/types.ts`. Data comes from the `studio-web` workspace (`../web`).

```sh
npm ci                                          # From the repository root
EXPO_PUBLIC_STUDIO_ORIGIN=https://next.studio.excloo.com npm start -w app
npm run build -w app                            # Web export and service worker in dist/
npm run check -w app                            # Lint, and types for iPhone and the web
```

Native sign-in returns to `createURL("auth")`, which Studio accepts only when it is listed in `auth.native-redirect-uris`: `studio://auth` for builds, or Metro's `exp://<host>:8081/--/auth` for Expo Go.

iPhone builds use EAS from this folder: `eas build --profile development` for an internal development client, `--profile production` then `eas submit` for TestFlight. Both need an Expo login and the Apple team's credentials; the bundle identifier `com.excloo.studio` is also the APNs topic in `push.apns`.

## How to Add a Screen

1. **Route.** Add a file under `src/app/`. Pushed pages export `lazyScreen("YourScreen")` (`src/components/lazyScreen.tsx`), and the screen itself is exported from `src/components/pushed.tsx`. Pushed screens then load together after first paint, and nothing they share joins the entry. Only the four spaces in `src/app/(spaces)/` load up front.
2. **Layout from primitives only.** Build the screen from `src/ui`:
   - `Screen`, `FormView` and `ListRow` for pages and lists;
   - `MediaGrid` and `MediaTile` for media;
   - `Empty` and `Loading` for empty, failed and loading states;
   - `Menu` and `Button` for actions;
   - `confirm`, `prompt` and `notify` (from `@/ui/feedback`) for questions and notices.

   Screens set layout only: flex, gap and width, never colours, fonts or radii. `Platform.OS` doesn't belong in a screen. When a primitive is missing, ask the owner of `src/ui` (and of `plan/DESIGN.md`) for it rather than styling around it.

3. **Data.** Read and write through `studio-web` (`api.request("METHOD /path")`, `queries`, the cache hooks) from a module in `src/data/`. Data modules never import `@/ui`.
   - Account events keep the cache current: handle new ones in `web/src/cache/events.ts` or the plugin's `index.ts`.
   - Never poll or use `setInterval`.
   - A failed mutation already shows one failure notice (a native alert on iPhone, a toast on the web), so don't add per-call `onError` notices.
4. **Budget.** `npm run build -w app` fails when the files `index.html` loads up front exceed `BUDGET_KB` in `scripts/budget.ts`. Keep feature code behind a lazy route or a lazily loaded body, and raise the budget only with the owner's agreement.
5. **Checks.** Run `npm run check -w app` before committing (lint, plus types for iPhone and the web). Browser specs aren't set up yet, so verify on next.studio or the sample-data preview, and list what needs an iPhone.
