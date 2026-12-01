import { enhance, type UniversalHandler } from "@universal-middleware/core";
import { onBug, serve } from "telefunc";
import { reportUnexpectedRequestError, reportUnexpectedServerError } from "./error-handling";
import { checkSecurityRateLimit } from "./security/rate-limit";

onBug((cause) => {
  reportUnexpectedServerError("telefunc", cause);
});

// Note: Vike's Universal Middleware provides the page and auth context before
// this handler runs, so Telefunc must remain in the same Vike request chain.
export const telefuncHandler: UniversalHandler = enhance(
  async (request, context, runtime) => {
    try {
      const db = (runtime as { env?: { DB?: D1Database } }).env?.DB
        ?? (context as { env?: { DB?: D1Database } }).env?.DB;
      const clientIp = request.headers.get("CF-Connecting-IP");
      if (db) {
        const isAdmin = Boolean((context as { isAdmin?: boolean }).isAdmin);
        const check = await checkSecurityRateLimit(db, {
          action: isAdmin ? "ADMIN_TELEFUNC" : "TELEFUNC",
          clientIp,
        });
        if (!check.allowed) {
          return new Response(JSON.stringify({ error: true, code: "RATE_LIMITED" }), {
            status: 429,
            headers: { "content-type": "application/json", "Retry-After": String(check.retryAfterSec) },
          });
        }
      }

      const httpResponse = await serve({
        request,
        context: {
          ...(context as object),
          ...(runtime as { runtime: "workerd"; env?: { DB: D1Database } }),
          // Telefunc does not automatically expose the active HTTP request
          // on its context. Pass it explicitly so server actions can resolve
          // the same region/currency that Vike used to render the page.
          request,
          // Cloudflare writes these headers at the edge. Do not trust arbitrary
          // forwarding headers for abuse-prevention identity.
          clientIp: request.headers.get("CF-Connecting-IP"),
        },
      });

      return new Response(httpResponse.getReadableWebStream(), {
        status: httpResponse.statusCode,
        headers: httpResponse.headers,
      });
    } catch (cause) {
      await reportUnexpectedRequestError("telefunc transport", cause, request);
      throw cause;
    }
  },
  {
    name: "my-app:telefunc-handler",
    path: `/_telefunc`,
    method: ["GET", "POST"],
    immutable: false,
  },
);
