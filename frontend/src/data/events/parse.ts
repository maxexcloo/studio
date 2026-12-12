// Incremental text/event-stream parser. Studio ends lines with "\n"; a "\r" before it is dropped.
export type Message = { data: string; event: string; id: string | undefined };

export function createParser(emit: (message: Message) => void) {
  let buffer = "";
  let data: string[] = [];
  let event = "";
  let id: string | undefined;

  function line(text: string) {
    if (text === "") {
      if (data.length > 0) emit({ data: data.join("\n"), event: event || "message", id });
      data = [];
      event = "";
      id = undefined;
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
    else if (field === "event") event = value;
    else if (field === "id" && !value.includes("\0")) id = value;
  }

  return (chunk: string) => {
    buffer += chunk;
    let end = buffer.indexOf("\n");
    while (end !== -1) {
      line(buffer.slice(0, end).replace(/\r$/, ""));
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf("\n");
    }
  };
}
