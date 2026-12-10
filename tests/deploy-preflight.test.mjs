import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const names = execFileSync("git", ["ls-tree", "--name-only", `${revision}:gas`], { cwd: root, encoding: "utf8" })
  .trim().split("\n").filter((name) => name === "appsscript.json" || name.endsWith(".js"));
const baseline = names.map((name) => ({
  name: name.replace(/\.(js|json)$/, ""),
  type: name.endsWith(".json") ? "JSON" : "SERVER_JS",
  source: execFileSync("git", ["show", `${revision}:gas/${name}`], { cwd: root, encoding: "utf8" }),
}));

for (const scenario of ["matching", "matching-description", "head-drift", "published-drift", "invalid-credential"]) {
  test(`deployment preflight: ${scenario}`, () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "gas-preflight-"));
    try {
      fs.writeFileSync(path.join(temporary, ".clasprc.json"), JSON.stringify({
        token: { client_id: "fake", client_secret: "fake", refresh_token: "fake" },
      }));
      fs.writeFileSync(path.join(temporary, "baseline.json"), JSON.stringify(baseline));
      const preload = path.join(temporary, "mock-fetch.mjs");
      fs.writeFileSync(preload, `
        import fs from 'node:fs';
        const base = JSON.parse(fs.readFileSync(process.env.HOME + '/baseline.json', 'utf8'));
        globalThis.fetch = async (url, options = {}) => {
          const method = options.method || 'GET';
          fs.appendFileSync(process.env.HOME + '/calls.jsonl', JSON.stringify({url, method}) + '\\n');
          const respond = (body, status = 200) => new Response(JSON.stringify(body), {status});
          if (url.includes('oauth2.googleapis.com')) {
            return process.env.SCENARIO === 'invalid-credential'
              ? respond({error: 'invalid_grant'}, 400) : respond({access_token: 'fake'});
          }
          if (method !== 'GET') return respond(url.endsWith('/versions') ? {versionNumber: 8} : {});
          if (url.includes('/deployments/')) return respond({deploymentConfig: {versionNumber: 7, description: 'GitHub Actions ' + process.env.BASELINE_REVISION}});
          const files = structuredClone(base);
          if ((process.env.SCENARIO === 'head-drift' && !url.includes('?')) ||
              (process.env.SCENARIO === 'published-drift' && url.includes('?'))) files[0].source += '\\n// remote edit';
          return respond({files});
        };
      `);
      const result = spawnSync(process.execPath, ["--import", preload, path.join(root, "gas/deploy-webapp.mjs")], {
        cwd: path.join(root, "gas"), encoding: "utf8",
        env: { ...process.env, HOME: temporary, SCENARIO: scenario, BASELINE_REVISION: revision, GAS_BASE_REVISION: scenario === "matching-description" ? "" : revision,
          GAS_SCRIPT_ID: "fake-script", GAS_DEPLOYMENT_ID: "fake-deployment" },
      });
      const calls = fs.readFileSync(path.join(temporary, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
      const mutations = calls.filter(({url, method}) => url.includes('script.googleapis.com') && method !== 'GET');
      if (scenario.startsWith("matching")) {
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(mutations.map(({method}) => method), ["PUT", "POST", "PUT"]);
        assert.match(result.stdout, /Verified Apps Script HEAD and deployed version 7/);
        assert.match(result.stdout, /Deployed Apps Script version 8/);
      } else {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, scenario === "invalid-credential" ? /Failed to refresh OAuth token/ : /differs from/);
        assert.equal(mutations.length, 0, "must preserve remote content on drift or expired credentials");
      }
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  });
}
