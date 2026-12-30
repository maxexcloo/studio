import { useSearchParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createSignal, Errored, Loading, onSettled, Show } from "solid-js";

import { appPath } from "../../lib/history/link";
import { DESTINATION, signIn, useSignInInfo } from "../../queries/account/settings";
import { queryClient } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { TextField } from "../../ui/fields/text-field";
import { LoadingState } from "../../ui/marks/empty";
import { ErrorMessage } from "../../ui/marks/error-message";
import { Mark } from "../../ui/marks/studio-mark";

// What went wrong, as Studio's single sign-on callback reports it in `sign-in`; any outcome, a
// sign-out or a session that ended in an open tab too, stops the automatic redirect.
const BANNERS: Record<string, string> = {
  failed: "Single sign-on didn't finish. Try again.",
  refused: "Account disabled or deleted. Ask an administrator.",
  unavailable: "Single sign-on is unavailable right now.",
};
const LOGIN = "/api/auth/login";

/** Sign-in, standalone: loading and offline states, the local card or first-run set-up, single sign-on, and a line for what went wrong. */
export default function SignIn() {
  const [search] = useSearchParams<{ "sign-in"?: string }>();
  const banner = () => BANNERS[search["sign-in"] ?? ""];
  return (
    <main class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 pt-[env(safe-area-inset-top)] pb-(--safe-bottom)">
      <div class="flex items-center gap-2.5">
        <Mark class="h-7" />
        <span class="text-2xl leading-none font-[750] tracking-[-0.03em] whitespace-nowrap font-stretch-[112%]">
          Studio.
        </span>
      </div>
      <Show when={banner()}>
        {(b) => <ErrorMessage class="w-full max-w-sm text-center">{b()}</ErrorMessage>}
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
              <LoadingState label="Loading Studio" compact />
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
        Try Again
      </Button>
    </Card>
  );
}

function Form() {
  const info = useSignInInfo();
  const [search] = useSearchParams<{ next?: string; password?: string; "sign-in"?: string }>();
  const [name, setName] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [confirm, setConfirm] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // Beside single sign-on, an administrator's password signs in only from `?password=1`.
  const local = () =>
    info.data?.mode === "local" || (!!info.data?.password && search.password !== undefined);
  const setUp = () => !!info.data?.setUp;
  const next = () => appPath(search.next);
  // The callback returns to the app's root, so this tab remembers the page it signed in from.
  const remember = () => {
    const to = next();
    if (to) sessionStorage.setItem(DESTINATION, to);
  };
  // Single sign-on goes straight to it, unless a sign-in or session just ended or failed.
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
            ? "Create the first account. It will be the administrator."
            : "Your creative workspace."}
        </p>
      </div>
      <Show
        when={local()}
        fallback={
          <Button as="a" href={LOGIN} class="w-full" onClick={remember}>
            Sign In
          </Button>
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
              Use letters, digits, dots, dashes or underscores. Passwords need at least 8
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
          <Show when={setUp()}>
            <TextField
              label="Confirm Password"
              type="password"
              autocomplete="new-password"
              value={confirm()}
              onChange={setConfirm}
            />
          </Show>
          <Button
            type="submit"
            class="w-full"
            pending={busy()}
            disabled={!name() || !password() || (setUp() && confirm() !== password())}
          >
            {setUp() ? "Create Account" : "Sign In"}
          </Button>
        </form>
      </Show>
    </Card>
  );
}
