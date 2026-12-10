import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const scriptId = process.env.GAS_SCRIPT_ID;
const deploymentId = process.env.GAS_DEPLOYMENT_ID;
const baseRevision = process.env.GAS_BASE_REVISION;
const credentialsPath = path.join(process.env.HOME, ".clasprc.json");

if (!scriptId) {
  throw new Error("GAS_SCRIPT_ID is required.");
}

if (!deploymentId) {
  throw new Error("GAS_DEPLOYMENT_ID is required.");
}

const claspCredentials = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
const credentials = claspCredentials.tokens?.default || claspCredentials.token;

if (!credentials?.client_id || !credentials?.client_secret || !credentials?.refresh_token) {
  throw new Error("Invalid clasp credentials.");
}

const accessToken = await refreshAccessToken_(credentials);
const headers = {
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/json",
};

const files = readAppsScriptFiles_(process.cwd());
await verifyCurrentContent_(scriptId, deploymentId, baseRevision, headers);
await updateProjectContent_(scriptId, files, headers);

const version = await createVersion_(scriptId, headers);
await updateDeployment_(scriptId, deploymentId, version.versionNumber, headers);

console.log(`Deployed Apps Script version ${version.versionNumber} to ${deploymentId}.`);

async function refreshAccessToken_(credentials) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: credentials.client_id,
      client_secret: credentials.client_secret,
      refresh_token: credentials.refresh_token,
      grant_type: "refresh_token",
    }),
  });

  if (!response.ok) {
    throw new Error(`Failed to refresh OAuth token: ${response.status} ${await response.text()}`);
  }

  const payload = await response.json();
  return payload.access_token;
}

function readAppsScriptFiles_(directory) {
  const files = [
    {
      name: "appsscript",
      type: "JSON",
      source: fs.readFileSync(path.join(directory, "appsscript.json"), "utf8"),
    },
  ];

  fs.readdirSync(directory)
    .filter((fileName) => fileName.endsWith(".js"))
    .sort()
    .forEach((fileName) => {
      files.push({
        name: fileName.replace(/\.js$/, ""),
        type: "SERVER_JS",
        source: fs.readFileSync(path.join(directory, fileName), "utf8"),
      });
    });

  return files;
}

async function verifyCurrentContent_(scriptId, deploymentId, revision, headers) {
  const basePath = `https://script.googleapis.com/v1/projects/${scriptId}`;
  const deploymentResponse = await fetch(`${basePath}/deployments/${deploymentId}`, { headers });
  if (!deploymentResponse.ok) {
    throw new Error(`Failed to read current Apps Script deployment: ${deploymentResponse.status}`);
  }
  const deployment = await deploymentResponse.json();
  const versionNumber = deployment.deploymentConfig.versionNumber;
  if (!versionNumber) throw new Error("Current Apps Script deployment has no immutable version.");

  revision = revision || /^GitHub Actions ([a-f0-9]{40})$/.exec(deployment.deploymentConfig.description || "")?.[1];
  if (!revision || /^0+$/.test(revision)) {
    throw new Error("Cannot identify the published source revision. Set GAS_BASE_REVISION to the verified published commit.");
  }
  const gitOptions = { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" };
  const names = execFileSync("git", ["ls-tree", "--name-only", `${revision}:gas`], gitOptions)
    .trim().split("\n").filter((name) => name === "appsscript.json" || name.endsWith(".js"));
  if (!names.includes("appsscript.json")) throw new Error("Expected GAS source is incomplete.");
  const expected = names.map((name) => ({
    name: name.replace(/\.(js|json)$/, ""),
    type: name.endsWith(".json") ? "JSON" : "SERVER_JS",
    source: execFileSync("git", ["show", `${revision}:gas/${name}`], gitOptions),
  }));
  const canonical = (files) => JSON.stringify(files.map(({ name, type, source }) => ({
    name, type, source: source.replace(/\r\n/g, "\n").trim(),
  })).sort((a, b) => a.name.localeCompare(b.name)));

  for (const suffix of ["", `?versionNumber=${versionNumber}`]) {
    const response = await fetch(`${basePath}/content${suffix}`, { headers });
    if (!response.ok) throw new Error(`Failed to read current Apps Script source: ${response.status}`);
    const current = await response.json();
    if (canonical(current.files) !== canonical(expected)) {
      throw new Error(`Apps Script ${suffix ? "published version" : "HEAD"} differs from ${revision}; deployment stopped to preserve remote edits.`);
    }
  }
  console.log(`Verified Apps Script HEAD and deployed version ${versionNumber} against ${revision}.`);
}

async function updateProjectContent_(scriptId, files, headers) {
  const response = await fetch(`https://script.googleapis.com/v1/projects/${scriptId}/content`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ files }),
  });

  if (!response.ok) {
    throw new Error(`Failed to update Apps Script content: ${response.status} ${await response.text()}`);
  }
}

async function createVersion_(scriptId, headers) {
  const response = await fetch(`https://script.googleapis.com/v1/projects/${scriptId}/versions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ description: `GitHub Actions ${process.env.GITHUB_SHA || "manual"}` }),
  });

  if (!response.ok) {
    throw new Error(`Failed to create Apps Script version: ${response.status} ${await response.text()}`);
  }

  return response.json();
}

async function updateDeployment_(scriptId, deploymentId, versionNumber, headers) {
  const response = await fetch(`https://script.googleapis.com/v1/projects/${scriptId}/deployments/${deploymentId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      deploymentConfig: {
        scriptId,
        versionNumber,
        manifestFileName: "appsscript",
        description: `GitHub Actions ${process.env.GITHUB_SHA || "manual"}`,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Failed to update Apps Script deployment: ${response.status} ${await response.text()}`);
  }
}
