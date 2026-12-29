{{- define "studio.name" -}}
{{- printf "%s-%s" .Release.Name (default .Chart.Name .Values.nameOverride) | trunc 46 | trimSuffix "-" -}}
{{- end -}}

{{- define "studio.secret" -}}
{{- default (printf "%s-auth" (include "studio.name" .)) .Values.database.existingSecret -}}
{{- end -}}

{{- define "studio.labels" -}}
app.kubernetes.io/name: {{ default .Chart.Name .Values.nameOverride | quote }}
app.kubernetes.io/instance: {{ .Release.Name | quote }}
{{- end -}}

{{- define "studio.security" -}}
runAsNonRoot: true
runAsUser: 65532
runAsGroup: 65532
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: ["ALL"]
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "studio.env" -}}
- name: {{ .prefix }}USER
  valueFrom:
    secretKeyRef:
      name: {{ include "studio.secret" .root }}
      key: username
- name: {{ .prefix }}{{ .pass }}
  valueFrom:
    secretKeyRef:
      name: {{ include "studio.secret" .root }}
      key: password
{{- end -}}
