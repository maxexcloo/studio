// The web APIs Hermes and Expo provide beyond React Native's own types. The native type check
// leaves out the DOM library, so shared code can use only these and React Native's globals.
declare function btoa(data: string): string;
declare function queueMicrotask(callback: () => void): void;

interface ReadableStreamReadResult<T> {
  done: boolean;
  value?: T;
}

interface ReadableStreamDefaultReader<T> {
  read(): Promise<ReadableStreamReadResult<T>>;
}

interface ReadableStream<R> {
  getReader(): ReadableStreamDefaultReader<R>;
}

interface Response {
  readonly body: ReadableStream<Uint8Array> | null;
}

declare class TextDecoder {
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}

declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
