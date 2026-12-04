import { Component, type ReactNode } from "react";

import { ACTIONS, Button, State } from "@/kit";
import { reloadForNewBuild } from "@/platform/serviceWorker";

/** Catches a page that failed to load or render, so the app shows why and a way on, never blank. */
export class Recover extends Component<
  { children: ReactNode },
  { failed: boolean; reloading: boolean }
> {
  override state = { failed: false, reloading: false };

  static getDerivedStateFromError(error: unknown) {
    // A lazy chunk from a build the server replaced: load the new build once.
    const stale = error instanceof TypeError && /import|module/i.test(error.message);
    return { failed: true, reloading: stale && reloadForNewBuild() };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.reloading) {
      return (
        <State
          description="Studio was updated; loading the new version."
          kind="loading"
          title="Updating"
        />
      );
    }
    return (
      <State
        action={
          <Button icon={ACTIONS.retry.icon} onPress={() => location.reload()} variant="primary">
            {ACTIONS.retry.label}
          </Button>
        }
        description="This page couldn’t load, perhaps while Studio was updating. Retry loads it again."
        kind="failed"
        title="Couldn’t Open This Page"
      />
    );
  }
}
