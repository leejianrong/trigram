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
- { name: S3_ENDPOINT, value: {{ required "s3.endpoint is required when garage.enabled is false" .Values.s3.endpoint | quote }} }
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
{{- define "trigram.optimizerName" -}}{{ include "trigram.name" . }}-optimizer{{- end -}}
{{- define "trigram.optimizerImage" -}}{{ .Values.optimizer.image.repository }}:{{ .Values.optimizer.image.tag | default .Chart.AppVersion }}{{- end -}}
{{/* Where the optimizer may fetch and put objects: Garage's Service, or the external S3 endpoint. */}}
{{- define "trigram.s3Origin" -}}
{{- if .Values.garage.enabled }}http://{{ include "trigram.garageHost" . }}:3900{{ else }}{{ required "s3.endpoint is required when garage.enabled is false" .Values.s3.endpoint | trimSuffix "/" }}{{ end -}}
{{- end -}}
