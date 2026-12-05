// The confirmation and text prompt dialogs, loaded with the first one asked for.
import { useState } from "react";

import { asking, pending, type PromptRequest } from "../feedback";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./alert-dialog";
import { Input } from "./input";

/** Mounted with the confirm host; a new request remounts the form with its own value. */
function PromptForm({ request }: { request: PromptRequest }) {
  const [text, setText] = useState(request.value ?? "");
  const close = (value: string | null) => {
    request.resolve(value);
    asking.set(null);
  };
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) close(text.trim());
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{request.title}</AlertDialogTitle>
        {request.message && <AlertDialogDescription>{request.message}</AlertDialogDescription>}
      </AlertDialogHeader>
      <Input
        aria-label={request.title}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        placeholder={request.placeholder}
        value={text}
      />
      <AlertDialogFooter>
        <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
        <AlertDialogAction disabled={!text.trim()} type="submit">
          {request.confirm}
        </AlertDialogAction>
      </AlertDialogFooter>
    </form>
  );
}

function PromptHost() {
  const request = asking.useValue();
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (open || !request) return;
        request.resolve(null);
        asking.set(null);
      }}
      open={request !== null}
    >
      <AlertDialogContent size="sm">
        {request && <PromptForm request={request} />}
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function Dialogs() {
  const request = pending.useValue();
  const close = (ok: boolean) => {
    request?.resolve(ok);
    pending.set(null);
  };
  return (
    <>
      <PromptHost />
      <AlertDialog onOpenChange={(open) => !open && close(false)} open={request !== null}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{request?.title}</AlertDialogTitle>
            <AlertDialogDescription>{request?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{request?.cancel ?? "Cancel"}</AlertDialogCancel>
            <AlertDialogAction onClick={() => close(true)} variant="destructive">
              {request?.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
