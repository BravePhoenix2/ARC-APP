import next from "next";
import { testnetConfigurationIssues } from "../lib/testnetReadiness.ts";
import { createRenderServer } from "../lib/renderServer.ts";

const issues = testnetConfigurationIssues({ ...process.env, RENDER: "true" });
const port = Number(process.env.PORT || 10000);
if (issues.length || !Number.isInteger(port) || port < 1 || port > 65535) {
  for (const issue of issues) console.error(issue);
  console.error("Render startup refused: complete the guarded origin configuration and PORT.");
  process.exitCode = 1;
} else {
  // next.config refuses an accidental `next start` on Render without this entrypoint.
  process.env.ARTIQ_RENDER_ORIGIN_GUARD = "1";
  const app = next({ dev: false, hostname: "0.0.0.0", port });
  try {
    await app.prepare();
    const server = createRenderServer(app.getRequestHandler());
    server.listen(port, "0.0.0.0", () => console.log("Artic Render origin guard is ready."));
    const shutdown = () => {
      server.close(() => { void app.close().finally(() => process.exit(0)); });
      setTimeout(() => process.exit(0), 10_000).unref();
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  } catch {
    console.error("Artic Render server failed to initialize.");
    process.exitCode = 1;
  }
}
