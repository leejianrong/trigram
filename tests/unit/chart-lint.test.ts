import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs module without types
import { lintManifests } from "../../scripts/chart-lint.mjs";

const container = (over = "") => `
        - name: c
          image: x:1
          resources:
            requests: { cpu: 10m, memory: 10Mi }
            limits: { cpu: 100m, memory: 100Mi }
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: [ALL] }${over}`;
const deploy = (o: { container?: string; pod?: string; extra?: string } = {}) => `
apiVersion: apps/v1
kind: Deployment
metadata: { name: d }
spec:
  template:
    spec:
      automountServiceAccountToken: false
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms:
              - matchExpressions: [{ key: node-role.kubernetes.io/control-plane, operator: DoesNotExist }]
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        seccompProfile: { type: RuntimeDefault }${o.pod ?? ""}
      containers:${o.container ?? container()}${o.extra ?? ""}
`;
const opts = { avoidControlPlane: true };
const lint = (y: string, o = opts) => lintManifests(y, o) as string[];

describe("lintManifests", () => {
  it("passes a restricted Deployment", () => expect(lint(deploy())).toEqual([]));
  it("rejects cluster-scoped kinds", () => {
    for (const kind of ["Namespace", "ClusterRole", "ClusterRoleBinding", "CustomResourceDefinition"]) {
      expect(lint(`apiVersion: v1\nkind: ${kind}\nmetadata: { name: x }\n`).join()).toContain(kind);
    }
  });
  it("requires requests and limits on every container", () => {
    const bad = `
        - name: c
          image: x
          resources: { requests: { cpu: 1m, memory: 1Mi }, limits: { memory: 1Mi } }
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }`;
    expect(lint(deploy({ container: bad })).join()).toMatch(/limits\.cpu/);
  });
  it("checks init containers too", () => {
    const y = deploy().replace("      containers:", "      initContainers:\n        - name: i\n          image: x\n      containers:");
    expect(lint(y).length).toBeGreaterThan(0);
  });
  it("requires the restricted securityContext", () => {
    expect(lint(deploy({ container: container().replace("allowPrivilegeEscalation: false", "allowPrivilegeEscalation: true") })).join()).toMatch(/allowPrivilegeEscalation/);
    expect(lint(deploy({ container: container().replace("drop: [ALL]", "drop: [NET_RAW]") })).join()).toMatch(/drop ALL/);
    expect(lint(deploy().replace("runAsUser: 1000", "runAsUser: 0")).join()).toMatch(/runAsUser/);
    expect(lint(deploy().replace("runAsNonRoot: true", "runAsNonRoot: false")).join()).toMatch(/runAsNonRoot/);
    expect(lint(deploy().replace("RuntimeDefault", "Unconfined")).join()).toMatch(/seccomp/);
    expect(lint(deploy().replace("readOnlyRootFilesystem: true", "readOnlyRootFilesystem: false")).join()).toMatch(/readOnlyRootFilesystem/);
  });
  it("accepts container-level runAsUser and seccomp", () => {
    const y = deploy({ container: container("\n            runAsNonRoot: true\n            runAsUser: 1000\n            seccompProfile: { type: RuntimeDefault }") }).replace(/      securityContext:[\s\S]*?      containers:/, "      securityContext: {}\n      containers:");
    expect(lint(y)).toEqual([]);
  });
  it("rejects hostPath and host namespaces", () => {
    expect(lint(deploy({ extra: "\n      volumes: [{ name: h, hostPath: { path: /x } }]" })).join()).toMatch(/hostPath/);
    expect(lint(deploy({ pod: "\n      hostNetwork: true" })).join()).toMatch(/hostNetwork/);
  });
  it("requires automountServiceAccountToken false", () => {
    expect(lint(deploy().replace("automountServiceAccountToken: false", "")).join()).toMatch(/automountServiceAccountToken/);
  });
  it("checks CronJob pod templates", () => {
    const cj = `apiVersion: batch/v1\nkind: CronJob\nmetadata: { name: j }\nspec:\n  jobTemplate:\n    spec:\n      template:\n        spec:\n          containers: [{ name: c, image: x }]\n`;
    expect(lint(cj).length).toBeGreaterThan(0);
  });
  it("control-plane avoidance is only required when asked", () => {
    const y = deploy().replace(/      affinity:[\s\S]*?DoesNotExist \}\]\n/, "");
    expect(lint(y, { avoidControlPlane: true }).join()).toMatch(/control-plane/);
    expect(lint(y, {} as never)).toEqual([]);
  });
  it("noSecrets rejects Secret objects", () => {
    const s = "apiVersion: v1\nkind: Secret\nmetadata: { name: s }\n";
    expect(lint(s, { noSecrets: true } as never).join()).toMatch(/Secret/);
    expect(lint(s, {} as never)).toEqual([]);
  });
  it("requireDigest checks CNPG images", () => {
    const c = (img: string) => `apiVersion: postgresql.cnpg.io/v1\nkind: Cluster\nmetadata: { name: db }\nspec: { imageName: "${img}" }\n`;
    expect(lint(c("ghcr.io/x/pg:17@sha256:TODO-digest"), { requireDigest: true } as never).join()).toMatch(/digest/);
    expect(lint(c(`ghcr.io/x/pg:17@sha256:${"a".repeat(64)}`), { requireDigest: true } as never)).toEqual([]);
    expect(lint(c("ghcr.io/x/pg:17@sha256:TODO-digest"), {} as never)).toEqual([]);
  });
});
