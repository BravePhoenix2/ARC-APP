import { config } from "dotenv";
import { testnetConfigurationIssues } from "../lib/testnetReadiness";

config({ path: ".env.local", quiet: true });
const issues = testnetConfigurationIssues({ ...process.env, RENDER: "true" });
if (issues.length) {
  for (const issue of issues) console.error(`- ${issue}`);
  console.error("Render configuration is incomplete. No provider calls or data changes were performed.");
  process.exitCode = 1;
} else {
  console.log("Render environment checks passed. Migration and hosted acceptance remain separate.");
}
