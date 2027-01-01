#!/usr/bin/env node
// Release version checks (TRI-116, docs/releasing.md). The pure functions are unit-tested; the CLI is thin.
//   node scripts/release-version.mjs [vX.Y.Z]            package.json, Chart.yaml version and appVersion agree (and match the tag)
//   node scripts/release-version.mjs --bump-values X.Y.Z  rewrite the `# release-tag` lines in values-homelab.yaml
import { readFileSync, writeFileSync } from "node:fs";

const SEMVER = /^\d+\.\d+\.\d+$/;

/** Problems (empty when fine). `tag` is optional: without it only the three files are compared. */
export function checkVersions({ tag, packageVersion, chartVersion, chartAppVersion }) {
  const problems = [];
  let want = packageVersion;
  if (tag !== undefined) {
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) problems.push(`tag ${tag} is not vX.Y.Z`);
    else want = tag.slice(1);
    if (want !== packageVersion) problems.push(`package.json version ${packageVersion} does not match tag ${tag}`);
  } else if (!SEMVER.test(packageVersion)) problems.push(`package.json version ${packageVersion} is not X.Y.Z`);
  if (chartVersion !== want) problems.push(`Chart.yaml version ${chartVersion} does not match ${want}`);
  if (chartAppVersion !== want) problems.push(`Chart.yaml appVersion ${chartAppVersion} does not match ${want}`);
  return problems;
}

export function parseChartVersions(chartYaml) {
  const get = (k) => chartYaml.match(new RegExp(`^${k}:\\s*"?([^"\\s#]+)"?`, "m"))?.[1];
  return { chartVersion: get("version"), chartAppVersion: get("appVersion") };
}

/** Rewrites every line ending in `# release-tag` that holds a `tag: "..."` value. */
export function bumpImageTags(text, version) {
  let count = 0;
  const out = text.replace(/^(\s*tag:\s*)"[^"]*"(\s*# release-tag)\s*$/gm, (_m, a, b) => {
    count++;
    return `${a}"${version}"${b}`;
  });
  return { text: out, count };
}

function main(argv) {
  const [a, b] = argv;
  if (a === "--bump-values") {
    if (!SEMVER.test(b ?? "")) throw new Error("usage: --bump-values X.Y.Z");
    const file = "deploy/helm/trigram/values-homelab.yaml";
    const { text, count } = bumpImageTags(readFileSync(file, "utf8"), b);
    if (count !== 2) throw new Error(`expected 2 '# release-tag' lines in ${file}, found ${count}`);
    writeFileSync(file, text);
    console.log(`${file}: image tags set to ${b}`);
    return;
  }
  const packageVersion = JSON.parse(readFileSync("package.json", "utf8")).version;
  const problems = checkVersions({ tag: a, packageVersion, ...parseChartVersions(readFileSync("deploy/helm/trigram/Chart.yaml", "utf8")) });
  if (problems.length) {
    for (const p of problems) console.error(`release-version: ${p}`);
    process.exit(1);
  }
  console.log(`versions ok: ${packageVersion}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
