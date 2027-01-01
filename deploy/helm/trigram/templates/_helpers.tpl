{{- define "trigram.name" -}}{{ .Release.Name }}-trigram{{- end -}}
{{- define "trigram.labels" -}}
app.kubernetes.io/name: trigram
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}
{{- define "trigram.selector" -}}
app.kubernetes.io/name: trigram
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}
{{- define "trigram.image" -}}{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}{{- end -}}
{{- define "trigram.secretName" -}}{{ .Values.secrets.existingSecret | default (printf "%s-secrets" (include "trigram.name" .)) }}{{- end -}}
{{- define "trigram.pgBuiltin" -}}{{ if eq .Values.postgres.mode "builtin" }}true{{ end }}{{- end -}}
{{- define "trigram.cnpgName" -}}{{ required "postgres.cnpg.name is required" .Values.postgres.cnpg.name }}{{- end -}}
{{- define "trigram.pgHost" -}}{{ include "trigram.name" . }}-postgres{{- end -}}
{{- define "trigram.garageHost" -}}{{ include "trigram.name" . }}-garage{{- end -}}

{{/* Environment shared by the app and the Garage bootstrap job: the S3 settings. */}}
{{- define "trigram.s3Env" -}}
{{- if .Values.garage.enabled }}
- { name: S3_ENDPOINT, value: "http://{{ include "trigram.garageHost" . }}:3900" }
- { name: S3_BUCKET, value: {{ index .Values.garage.buckets 0 | quote }} }
- { name: S3_REGION, value: garage }
- name: S3_ACCESS_KEY_ID
  valueFrom: { secretKeyRef: { name: {{ include "trigram.secretName" . }}, key: s3-access-key-id } }
- name: S3_SECRET_ACCESS_KEY
  valueFrom: { secretKeyRef: { name: {{ include "trigram.secretName" . }}, key: s3-secret-access-key } }
{{- else }}
{{- if .Values.s3.endpointFromSecret }}
- name: S3_ENDPOINT
  valueFrom: { secretKeyRef: { name: {{ required "s3.existingSecret is required when garage.enabled is false" .Values.s3.existingSecret }}, key: S3_ENDPOINT, optional: true } }
{{- else }}
- { name: S3_ENDPOINT, value: {{ required "s3.endpoint is required when garage.enabled is false" .Values.s3.endpoint | quote }} }
{{- end }}
- { name: S3_BUCKET, value: {{ .Values.s3.bucket | quote }} }
- { name: S3_REGION, value: {{ .Values.s3.region | quote }} }
- name: S3_ACCESS_KEY_ID
  valueFrom: { secretKeyRef: { name: {{ required "s3.existingSecret is required when garage.enabled is false" .Values.s3.existingSecret }}, key: {{ .Values.s3.accessKeyIdKey }} } }
- name: S3_SECRET_ACCESS_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.s3.existingSecret }}, key: {{ .Values.s3.secretAccessKeyKey }} } }
{{- end }}
{{- end -}}

{{- define "trigram.podSecurity" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
seccompProfile: { type: RuntimeDefault }
{{- end -}}
{{- define "trigram.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end -}}
{{/* Keeps a pod off control-plane nodes when affinity.avoidControlPlane is set. Indent with nindent at the pod spec level. */}}
{{- define "trigram.affinity" -}}
{{- if .Values.affinity.avoidControlPlane }}
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
        - matchExpressions:
            - { key: node-role.kubernetes.io/control-plane, operator: DoesNotExist }
{{- end }}
{{- end -}}
{{/* Egress rule to the S3 store: a namespace (s3.egress.namespace), the in-chart Garage, or public addresses on 443. */}}
{{- define "trigram.s3Egress" -}}
{{- if and (not .Values.garage.enabled) (eq .Values.s3.egress.mode "internet") }}
- to:
    - ipBlock:
        cidr: 0.0.0.0/0
        except: [10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16, 127.0.0.0/8]
  ports: [{ port: 443 }]
{{- else if .Values.garage.enabled }}
- to:
    - podSelector:
        matchLabels: {{- include "trigram.selector" (dict "root" . "component" "garage") | nindent 10 }}
  ports: [{ port: 3900 }]
{{- else if .Values.s3.egress.namespace }}
- to:
    - namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: {{ .Values.s3.egress.namespace | quote }} }
  ports: [{ port: {{ .Values.s3.egress.port }} }]
{{- else }}
- to:
    - ipBlock:
        cidr: 0.0.0.0/0
        except: [10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16, 127.0.0.0/8]
  ports: [{ port: 443 }]
{{- end }}
{{- end -}}
{{- define "trigram.optimizerName" -}}{{ include "trigram.name" . }}-optimizer{{- end -}}
{{- define "trigram.optimizerImage" -}}{{ .Values.optimizer.image.repository }}:{{ .Values.optimizer.image.tag | default .Chart.AppVersion }}{{- end -}}
{{/* Where the optimizer may fetch and put objects: Garage's Service, or the external S3 endpoint. */}}
{{- define "trigram.s3Origin" -}}
{{- if .Values.garage.enabled }}http://{{ include "trigram.garageHost" . }}:3900{{ else }}{{ required "s3.endpoint is required when garage.enabled is false" .Values.s3.endpoint | trimSuffix "/" }}{{ end -}}
{{- end -}}
