import { useNavigate, useSearchParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createSignal, Errored, Loading, Show } from "solid-js";

import { signIn, useSignInInfo } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Field } from "./field";

const BANNERS: Record<string, string> = {
  "signed-out": "You're signed out.",
  failed: "Sign-in didn't finish. Try again.",
  refused: "This account can't use Studio. Ask an administrator for access.",
  unavailable: "Single sign-on isn't answering. Try again soon.",
  expired: "Your session ended. Sign in to carry on.",
};

/** Sign-in, standalone: loading and offline states, the local card or first-run set-up, single sign-on, and outcome banners. */
export default function SignIn() {
  const [search] = useSearchParams<
    { next?: string; setup?: string; offline?: string } & Record<string, string>
  >();
  const banner = () => Object.keys(BANNERS).find((k) => search[k]);
  return (
    <main class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 pt-[env(safe-area-inset-top)] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div class="flex items-center gap-2 text-lg font-medium">
        <svg viewBox="0 0 24 24" class="size-7" aria-hidden="true">
          <circle cx="12" cy="12" r="10" fill="currentColor" />
          <circle cx="12" cy="12" r="4.5" fill="var(--brand)" />
        </svg>
        Studio
      </div>
      <Show when={banner()}>
        {(b) => (
          <p
            role="status"
            class="w-full max-w-sm rounded-md border border-border px-4 py-3 text-sm"
          >
            {BANNERS[b()]}
          </p>
        )}
      </Show>
      <Show when={!search.offline} fallback={<Offline />}>
        <Errored fallback={(_e, reset) => <Offline retry={reset} />}>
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
      </Show>
    </main>
  );
}

const Card = (props: { children: JSX.Element }) => (
  <div class="w-full max-w-sm space-y-5 rounded-xl bg-surface p-6">{props.children}</div>
);

function Offline(props: { retry?: () => void }) {
  const [, setSearch] = useSearchParams();
  return (
    <Card>
      <div class="space-y-1">
        <h1 class="text-lg font-medium">Can't Reach Studio</h1>
        <p class="text-sm text-muted">Check your connection, or that Studio is running.</p>
      </div>
      <Button
        class="w-full"
        onClick={() => (props.retry ? props.retry() : setSearch({ offline: undefined }))}
      >
        Retry
      </Button>
    </Card>
  );
}

function Form() {
  const info = useSignInInfo();
  const navigate = useNavigate();
  const [search] = useSearchParams<{ next?: string; setup?: string }>();
  const [name, setName] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const setUp = () => !!search.setup || !!info.data?.setUp;
  const done = () => navigate(search.next ?? "/images", { replace: true });
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    signIn({ username: name(), password: password(), setUp: setUp() })
      .then(done, (err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };
  return (
    <Card>
      <div class="space-y-1">
        <h1 class="text-lg font-medium">{setUp() ? "Set Up Studio" : "Sign In"}</h1>
        <p class="text-sm text-muted">
          {setUp()
            ? "Create the first account. It becomes Studio's administrator."
            : "Use your Studio name and password."}
        </p>
      </div>
      <form class="space-y-4" onSubmit={submit}>
        <Field label="Name" autocomplete="username" value={name()} onChange={setName} autofocus />
        <Field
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
      <Show when={!setUp()}>
        <div class="flex items-center gap-3 text-xs text-muted">
          <span class="h-px flex-1 bg-separator" />
          or
          <span class="h-px flex-1 bg-separator" />
        </div>
        <Button variant="secondary" class="w-full" onClick={done}>
          Continue with Single Sign-On
        </Button>
      </Show>
    </Card>
  );
}
