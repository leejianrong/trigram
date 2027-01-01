#!/usr/bin/env node
// Policy checks on rendered Helm output (TRI-116): what Argo CD's restricted AppProject and pod security 'restricted' need.
//   helm template rel deploy/helm/trigram -f deploy/helm/trigram/values-homelab.yaml | node scripts/chart-lint.mjs --homelab
// Flags: --no-secrets (no Secret objects), --avoid-control-plane, --require-digest, or --homelab for all but the digest rule.
import { parseAllDocuments } from "yaml";

const CLUSTER_SCOPED = new Set(["Namespace", "ClusterRole", "ClusterRoleBinding", "CustomResourceDefinition", "PersistentVolume", "StorageClass", "PriorityClass", "IngressClass", "ValidatingWebhookConfiguration", "MutatingWebhookConfiguration", "APIService"]);

const podSpecOf = (d) => {
  switch (d.kind) {
    case "Pod": return d.spec;
    case "CronJob": return d.spec?.jobTemplate?.spec?.template?.spec;
    case "Deployment": case "StatefulSet": case "DaemonSet": case "Job": case "ReplicaSet": return d.spec?.template?.spec;
    default: return undefined;
  }
};

function lintPod(who, spec, opts, out) {
  const pod = spec.securityContext ?? {};
  if (spec.automountServiceAccountToken !== false) out.push(`${who}: automountServiceAccountToken must be false`);
  for (const k of ["hostNetwork", "hostPID", "hostIPC"]) if (spec[k]) out.push(`${who}: ${k} must not be set`);
  for (const v of spec.volumes ?? []) if (v.hostPath) out.push(`${who}: volume ${v.name} uses hostPath`);
  if (opts.avoidControlPlane) {
    const terms = spec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms ?? [];
    const ok = terms.some((t) => (t.matchExpressions ?? []).some((e) => e.key === "node-role.kubernetes.io/control-plane" && e.operator === "DoesNotExist"));
    if (!ok) out.push(`${who}: nodeAffinity must keep the pod off control-plane nodes`);
  }
  for (const c of [...(spec.initContainers ?? []), ...(spec.containers ?? [])]) {
    const w = `${who}/${c.name}`;
    const sc = c.securityContext ?? {};
    for (const [kind, res] of [["requests", "cpu"], ["requests", "memory"], ["limits", "cpu"], ["limits", "memory"]]) {
      if (!c.resources?.[kind]?.[res]) out.push(`${w}: resources.${kind}.${res} is missing`);
    }
    if (sc.allowPrivilegeEscalation !== false) out.push(`${w}: allowPrivilegeEscalation must be false`);
    if (!(sc.capabilities?.drop ?? []).includes("ALL")) out.push(`${w}: capabilities must drop ALL`);
    if (sc.readOnlyRootFilesystem !== true) out.push(`${w}: readOnlyRootFilesystem must be true`);
    if ((sc.runAsNonRoot ?? pod.runAsNonRoot) !== true) out.push(`${w}: runAsNonRoot must be true`);
    const uid = sc.runAsUser ?? pod.runAsUser;
    if (!Number.isInteger(uid) || uid === 0) out.push(`${w}: runAsUser must be a numeric non-root uid`);
    if ((sc.seccompProfile ?? pod.seccompProfile)?.type !== "RuntimeDefault") out.push(`${w}: seccompProfile must be RuntimeDefault`);
  }
}

/** Returns a list of problems found in a multi-document YAML string. */
export function lintManifests(yamlText, opts = {}) {
  const out = [];
  for (const doc of parseAllDocuments(yamlText)) {
    if (doc.errors.length) { out.push(`YAML error: ${doc.errors[0].message}`); continue; }
    const d = doc.toJS();
    if (!d?.kind) continue;
    const who = `${d.kind}/${d.metadata?.name}`;
    if (CLUSTER_SCOPED.has(d.kind)) out.push(`${who}: cluster-scoped kind ${d.kind} is not allowed`);
    if (opts.noSecrets && d.kind === "Secret") out.push(`${who}: Secret objects must not be rendered`);
    if (opts.requireDigest && d.kind === "Cluster" && d.apiVersion?.startsWith("postgresql.cnpg.io/") && !/@sha256:[0-9a-f]{64}$/.test(d.spec?.imageName ?? "")) out.push(`${who}: spec.imageName must be pinned by a real sha256 digest`);
    const spec = podSpecOf(d);
    if (spec) lintPod(who, spec, opts, out);
  }
  return out;
}

async function main(args) {
  const homelab = args.includes("--homelab");
  const opts = { noSecrets: homelab || args.includes("--no-secrets"), avoidControlPlane: homelab || args.includes("--avoid-control-plane"), requireDigest: args.includes("--require-digest") };
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const problems = lintManifests(text, opts);
  if (problems.length) {
    for (const p of problems) console.error(`chart-lint: ${p}`);
    process.exit(1);
  }
  console.log("chart-lint ok");
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
