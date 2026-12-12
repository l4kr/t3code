import * as NodeHttp2 from "node:http2";

import * as Effect from "effect/Effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";

const sessions = new Map<string, NodeHttp2.ClientHttp2Session>();

function sessionFor(origin: string): NodeHttp2.ClientHttp2Session {
  const existing = sessions.get(origin);
  if (existing && !existing.closed && !existing.destroyed) return existing;
  const session = NodeHttp2.connect(origin);
  session.on("error", () => sessions.delete(origin));
  session.on("close", () => sessions.delete(origin));
  session.on("goaway", () => sessions.delete(origin));
  session.setTimeout(5 * 60_000, () => session.close());
  session.unref();
  sessions.set(origin, session);
  return session;
}

export const http2Client = HttpClient.make((request, url, signal) =>
  Effect.callback<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>(
    (resume) => {
      let settled = false;
      const fail = (cause: unknown) => {
        if (settled) return;
        settled = true;
        resume(
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, cause }),
            }),
          ),
        );
      };
      let stream: NodeHttp2.ClientHttp2Stream;
      try {
        stream = sessionFor(url.origin).request({
          ...request.headers,
          ":method": request.method,
          ":path": `${url.pathname}${url.search}`,
        });
      } catch (cause) {
        fail(cause);
        return;
      }
      const onAbort = () => {
        settled = true;
        stream.close(NodeHttp2.constants.NGHTTP2_CANCEL);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const chunks: Buffer[] = [];
      let status = 0;
      const headers = new Headers();
      stream.on("response", (responseHeaders) => {
        status = Number(responseHeaders[":status"] ?? 0);
        for (const [name, value] of Object.entries(responseHeaders)) {
          if (name.startsWith(":") || value === undefined) continue;
          headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
        }
      });
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("error", (cause) => {
        signal.removeEventListener("abort", onAbort);
        fail(cause);
      });
      stream.on("end", () => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        if (status === 0) {
          fail(new Error("The stream ended without a response"));
          return;
        }
        settled = true;
        resume(
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), {
                status,
                headers,
              }),
            ),
          ),
        );
      });
      const body = request.body;
      stream.end(body._tag === "Uint8Array" ? body.body : undefined);
      return Effect.sync(onAbort);
    },
  ),
);

export const layer = Layer.succeed(HttpClient.HttpClient, http2Client);
