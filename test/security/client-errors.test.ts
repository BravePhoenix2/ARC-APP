import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InputValidationError, clientFailure } from "../../lib/inputValidation";
// @ts-expect-error The shared build scanner is plain Node.js.
import { clientSecretLeaks } from "../../scripts/check-client-secrets.mjs";

test("unexpected backend and parser errors never reach clients, while authored validation stays useful", () => {
  const secret = "regression-test-private-credential-marker";
  for (const error of [new Error(`Database failed: ${secret}`), { message: secret }, new TypeError(secret)]) {
    assert.deepEqual(clientFailure(error, "Please retry shortly."), { message: "Please retry shortly.", status: 503 });
  }
  assert.deepEqual(clientFailure(new SyntaxError(secret), "Retry"), { message: "Send valid JSON and try again.", status: 400 });
  assert.deepEqual(clientFailure(new InputValidationError("Only the creator can manage mint access.", 403), "Retry"), { message: "Only the creator can manage mint access.", status: 403 });

});
test("browser asset checks catch leaked Redis, database passwords and new Supabase secrets without echoing values", () => {
  const dir = mkdtempSync(join(tmpdir(), "artic-client-secrets-"));
  try {
    const file = join(dir, "client.js"), secret = "client-regression-private-marker";
    writeFileSync(file, `export const leaked = "${secret}";`);
    const leaks = clientSecretLeaks([file], [{ ARTIQ_SECURITY_REDIS_TOKEN: secret }]);
    assert.equal(leaks.length, 1); assert.ok(!JSON.stringify(leaks).includes(secret));
    assert.equal(clientSecretLeaks([file], [{ DATABASE_URL: `postgresql://user:${secret}@db.example/app` }]).length, 1);
    writeFileSync(file, "const leaked='sb_secret_synthetic_example_regression_key';");
    assert.equal(clientSecretLeaks([file], []).length, 1);
    writeFileSync(file, "const safe='public-app-id';"); assert.deepEqual(clientSecretLeaks([file], [{ NEXT_PUBLIC_PRIVY_APP_ID: "public-app-id" }]), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
