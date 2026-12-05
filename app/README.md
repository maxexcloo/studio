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
