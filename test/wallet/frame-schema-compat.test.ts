import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("patched wallet frame validators preserve every exported protocol schema's accepted data", async () => {
  const module = await import(new URL("../../node_modules/@reown/appkit-wallet/dist/esm/src/W3mFrameSchema.js", import.meta.url).href);
  const cases = JSON.parse(readFileSync(new URL("fixtures/frame-schema.json", import.meta.url), "utf8"));
  for (const fixture of cases) {
    const schema = fixture.name.split(".").reduce((value: Record<string, unknown>, key: string) => value[key], module);
    const parsed = schema.safeParse(fixture.input);
    assert.equal(parsed.success, true, fixture.name);
    assert.deepEqual(parsed.data, fixture.output, fixture.name);
    if (fixture.rejectsNull) assert.equal(schema.safeParse(null).success, false, fixture.name);
  }
  const { AppSwitchNetworkRequest, AppConnectEmailRequest, RpcEthSendTransactionRequest } = module;
  assert.equal(AppSwitchNetworkRequest.safeParse({ chainId: { malicious: true } }).success, false);
  assert.equal(AppConnectEmailRequest.safeParse({ email: "not-an-email" }).success, false);
  assert.equal(RpcEthSendTransactionRequest.safeParse({ method: "personal_sign", params: [] }).success, false);
});
