import { useSearchParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createSignal, Errored, Loading, onSettled, Show } from "solid-js";

import { queryClient } from "../../queries/client";
import { appPath, DESTINATION, signIn, useSignInInfo } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Mark } from "../../ui/mark";
import { TextField } from "../../ui/text-field";

// What Studio's single sign-on callback reports in `sign-in`; any outcome stops the automatic redirect.
const BANNERS: Record<string, string> = {
  failed: "Single sign-on did not complete. Try again.",
  refused: "This account is disabled or was deleted. Ask an administrator.",
  "signed-out": "Signed out.",
  unavailable: "Single sign-on is unavailable right now.",
};
const LOGIN = "/api/auth/login";

/** Sign-in, standalone: loading and offline states, the local card or first-run set-up, single sign-on, and outcome banners. */
export default function SignIn() {
  const [search] = useSearchParams<{ "sign-in"?: string }>();
  const banner = () => BANNERS[search["sign-in"] ?? ""];
  return (
    <main class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 pt-[env(safe-area-inset-top)] pb-(--safe-bottom)">
      <div class="flex items-center gap-2.5 text-2xl font-semibold tracking-[-0.055em]">
        <Mark class="h-7" />
        <span>
          Studio<span class="text-brand">.</span>
        </span>
      </div>
      <Show when={banner()}>
        {(b) => (
          <p
            role="status"
            class="w-full max-w-sm rounded-md border border-border px-4 py-3 text-sm"
          >
            {b()}
          </p>
        )}
      </Show>
      <Errored
        fallback={(_e, reset) => (
          <Offline
            retry={() =>
              void queryClient
                .refetchQueries({ predicate: (q) => q.state.status === "error" })
                .then(reset)
            }
          />
        )}
      >
        <Loading
          fallback={
            <Card>
              <p
                role="status"
                class="flex items-center justify-center gap-2 py-6 text-sm text-muted"
              >
                <Spinner />
                Loading Studio
              </p>
            </Card>
          }
        >
          <Form />
        </Loading>
      </Errored>
    </main>
  );
}

const Card = (props: { children: JSX.Element }) => (
  <div class="w-full max-w-sm space-y-5 rounded-xl bg-surface p-6">{props.children}</div>
);

function Offline(props: { retry: () => void }) {
  return (
    <Card>
      <div class="space-y-1">
        <h1 class="text-lg font-medium">Can't Reach Studio</h1>
        <p class="text-sm text-muted">Check your connection, or that Studio is running.</p>
      </div>
      <Button class="w-full" onClick={() => props.retry()}>
        Retry
      </Button>
    </Card>
  );
}

function Form() {
  const info = useSignInInfo();
  const [search] = useSearchParams<{ next?: string; "sign-in"?: string }>();
  const [name, setName] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const local = () => info.data?.mode === "local";
  const setUp = () => !!info.data?.setUp;
  const next = () => appPath(search.next);
  // The callback returns to the app's root, so this tab remembers the page it signed in from.
  const remember = () => {
    const to = next();
    if (to) sessionStorage.setItem(DESTINATION, to);
  };
  // Single sign-on goes straight to it, unless a sign-in just ended or failed.
  onSettled(() => {
    if (info.data && !local() && !search["sign-in"]) {
      remember();
      location.replace(LOGIN);
    }
  });
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    signIn({ username: name(), password: password(), setUp: setUp() })
      .then(
        // A fresh load, so the account's own saved state loads with it.
        () => location.assign(next() ?? "/images"),
        (err: Error) => setError(err.message),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Card>
      <div class="space-y-1">
        <h1 class="text-lg font-medium">{local() && setUp() ? "Set Up Studio" : "Welcome Back"}</h1>
        <p class="text-sm text-muted">
          {local() && setUp()
            ? "Create the first account. It becomes Studio's administrator."
            : "Your creative workspace."}
        </p>
      </div>
      <Show
        when={local()}
        fallback={
          <a
            href={LOGIN}
            class="button button--primary button--brand button--md w-full"
            onClick={remember}
          >
            Sign In
          </a>
        }
      >
        <form class="space-y-4" onSubmit={submit}>
          <TextField
            label="Username"
            autocomplete="username"
            value={name()}
            onChange={setName}
            autofocus
          />
          <Show when={setUp()}>
            <p class="text-xs text-muted">
              Letters, digits, dots, dashes or underscores; the password needs at least 8
              characters.
            </p>
          </Show>
          <TextField
            label="Password"
            type="password"
            autocomplete={setUp() ? "new-password" : "current-password"}
            value={password()}
            onChange={setPassword}
            error={error()}
          />
          <Button type="submit" class="w-full" disabled={!name() || !password() || busy()}>
            {setUp() ? "Create Account" : "Sign In"}
          </Button>
        </form>
      </Show>
    </Card>
  );
}
