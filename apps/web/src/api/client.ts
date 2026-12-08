/**
 * Typed HTTP Client for CAD Studio Go + SQLite Backend (/api/v1/*)
 */

import type {
  AiConnectionProbeResult,
  AiDrawingContextDigest,
  AiPlanResponse,
  AiRouterConfig,
  Artifact,
  ArtifactKind,
  AuditRecord,
  BusinessObject,
  DwgConverterProfile,
  ExtractionCategory,
  ExtractionTemplate,
  ProcessingJob,
  Project,
  Resource,
  ResourceVersion,
  SystemHealthStatus,
  WorkspaceSnapshot,
} from '@cad-studio/contracts';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  if (!resp.ok) {
    let errMsg = `HTTP ${resp.status}`;
    try {
      const data = (await resp.json()) as { error?: string };
      if (data?.error) errMsg = data.error;
    } catch {
      // Fallback to status text
    }
    throw new Error(errMsg);
  }
  return (await resp.json()) as T;
}

export interface McpToolSpec {
  name: string;
  description: string;
  effect: string;
  requiresConfirmation: boolean;
  inputSchema: Record<string, unknown>;
}

export const studioApi = {
  getHealth(): Promise<SystemHealthStatus> {
    return requestJson<SystemHealthStatus>('/api/v1/health');
  },

  async listProjects(): Promise<Project[]> {
    const res = await requestJson<{ projects: Project[] }>('/api/v1/projects');
    return res.projects ?? [];
  },

  createProject(payload: { code: string; name: string; category: string; description: string }): Promise<Project> {
    return requestJson<Project>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateProject(
    projectId: string,
    payload: { name: string; category: string; description: string; status: 'active' | 'archived' }
  ): Promise<Project> {
    return requestJson<Project>(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  async listResources(projectId: string): Promise<Resource[]> {
    const res = await requestJson<{ resources: Resource[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/resources`
    );
    return res.resources ?? [];
  },

  uploadResource(
    projectId: string,
    file: File,
    opts?: { resourceId?: string; name?: string; versionLabel?: string; pdfScale?: number }
  ): Promise<{ resource: Resource; version: ResourceVersion }> {
    const form = new FormData();
    form.append('file', file);
    if (opts?.resourceId) form.append('resourceId', opts.resourceId);
    if (opts?.name) form.append('name', opts.name);
    if (opts?.versionLabel) form.append('versionLabel', opts.versionLabel);
    if (opts?.pdfScale && opts.pdfScale > 0) form.append('pdfScale', String(opts.pdfScale));
    return requestJson<{ resource: Resource; version: ResourceVersion }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/resources/upload`,
      {
        method: 'POST',
        body: form,
      }
    );
  },

  activateVersion(resourceId: string, versionId: string): Promise<Resource> {
    return requestJson<Resource>(
      `/api/v1/resources/${encodeURIComponent(resourceId)}/activate/${encodeURIComponent(versionId)}`,
      { method: 'POST' }
    );
  },

  getVersion(versionId: string): Promise<ResourceVersion> {
    return requestJson<ResourceVersion>(`/api/v1/versions/${encodeURIComponent(versionId)}`);
  },

  async fetchVersionBuffer(versionId: string, preferDerived = true): Promise<ArrayBuffer> {
    const endpoint = preferDerived ? 'render-content' : 'content';
    const resp = await fetch(`/api/v1/versions/${encodeURIComponent(versionId)}/${endpoint}`);
    if (!resp.ok) {
      throw new Error(`读取工程文件字节流失败 (HTTP ${resp.status})`);
    }
    return resp.arrayBuffer();
  },

  async listBusinessObjects(versionId: string): Promise<BusinessObject[]> {
    const res = await requestJson<{ objects: BusinessObject[] }>(
      `/api/v1/versions/${encodeURIComponent(versionId)}/business-objects`
    );
    return res.objects ?? [];
  },

  async saveBusinessObjects(
    versionId: string,
    category: ExtractionCategory | '',
    objects: BusinessObject[]
  ): Promise<BusinessObject[]> {
    const res = await requestJson<{ objects: BusinessObject[] }>(
      `/api/v1/versions/${encodeURIComponent(versionId)}/business-objects`,
      {
        method: 'PUT',
        body: JSON.stringify({ category, objects }),
      }
    );
    return res.objects ?? [];
  },

  async listArtifacts(projectId: string): Promise<Artifact[]> {
    const res = await requestJson<{ artifacts: Artifact[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/artifacts`
    );
    return res.artifacts ?? [];
  },

  createArtifact(
    projectId: string,
    payload: {
      jobId?: string;
      name: string;
      artifactKind: ArtifactKind;
      format: string;
      mimeType: string;
      reviewScope: 'confirmed_only' | 'all_candidates' | 'raw';
      recordCount: number;
      sourceVersionIds: string[];
      ruleVersion?: string;
      contentText?: string;
      contentBase64?: string;
    }
  ): Promise<Artifact> {
    return requestJson<Artifact>(`/api/v1/projects/${encodeURIComponent(projectId)}/artifacts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listJobs(projectId: string): Promise<ProcessingJob[]> {
    const res = await requestJson<{ jobs: ProcessingJob[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/jobs`
    );
    return res.jobs ?? [];
  },

  createJob(projectId: string, payload: Partial<ProcessingJob>): Promise<ProcessingJob> {
    return requestJson<ProcessingJob>(`/api/v1/projects/${encodeURIComponent(projectId)}/jobs`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listTemplates(): Promise<ExtractionTemplate[]> {
    const res = await requestJson<{ templates: ExtractionTemplate[] }>('/api/v1/templates');
    return res.templates ?? [];
  },

  upsertTemplate(tpl: ExtractionTemplate): Promise<ExtractionTemplate> {
    return requestJson<ExtractionTemplate>('/api/v1/templates', {
      method: 'POST',
      body: JSON.stringify(tpl),
    });
  },

  async listSnapshots(projectId: string): Promise<WorkspaceSnapshot[]> {
    const res = await requestJson<{ snapshots: WorkspaceSnapshot[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/snapshots`
    );
    return res.snapshots ?? [];
  },

  createSnapshot(projectId: string, snap: Partial<WorkspaceSnapshot>): Promise<WorkspaceSnapshot> {
    return requestJson<WorkspaceSnapshot>(`/api/v1/projects/${encodeURIComponent(projectId)}/snapshots`, {
      method: 'POST',
      body: JSON.stringify(snap),
    });
  },

  deleteSnapshot(snapshotId: string): Promise<{ deleted: boolean }> {
    return requestJson<{ deleted: boolean }>(`/api/v1/snapshots/${encodeURIComponent(snapshotId)}`, {
      method: 'DELETE',
    });
  },

  getSettings(): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>('/api/v1/settings');
  },

  putSettings(settings: Record<string, unknown>): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  },

  async listAudits(projectId: string): Promise<AuditRecord[]> {
    const res = await requestJson<{ audits: AuditRecord[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/audits`
    );
    return res.audits ?? [];
  },

  appendAudit(projectId: string, rec: Partial<AuditRecord>): Promise<AuditRecord> {
    return requestJson<AuditRecord>(`/api/v1/projects/${encodeURIComponent(projectId)}/audits`, {
      method: 'POST',
      body: JSON.stringify(rec),
    });
  },

  exportCatalogBackup(): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>('/api/v1/backup/export');
  },

  restoreCatalogBackup(bundle: Record<string, unknown>): Promise<{ restored: boolean; projectCount: number }> {
    return requestJson<{ restored: boolean; projectCount: number }>('/api/v1/backup/restore', {
      method: 'POST',
      body: JSON.stringify(bundle),
    });
  },

  async listMcpTools(): Promise<{ protocol: string; transport: string; tools: McpToolSpec[] }> {
    return requestJson<{ protocol: string; transport: string; tools: McpToolSpec[] }>('/api/v1/mcp/tools');
  },

  callMcpTool(projectId: string, tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; summary: string; result: unknown }> {
    return requestJson<{ ok: boolean; summary: string; result: unknown }>('/api/v1/mcp/call', {
      method: 'POST',
      body: JSON.stringify({ projectId, tool, arguments: args }),
    });
  },

  listConverterProfiles(): Promise<{
    configured: boolean;
    binaryFound: boolean;
    profiles: DwgConverterProfile[];
  }> {
    return requestJson<{ configured: boolean; binaryFound: boolean; profiles: DwgConverterProfile[] }>(
      '/api/v1/converters/profiles'
    );
  },

  convertDwgVersion(versionId: string): Promise<ResourceVersion> {
    return requestJson<ResourceVersion>(`/api/v1/versions/${encodeURIComponent(versionId)}/convert-dwg`, {
      method: 'POST',
      body: '{}',
    });
  },

  reprocessPdfVersion(versionId: string, drawingScale: number): Promise<ResourceVersion> {
    return requestJson<ResourceVersion>(`/api/v1/versions/${encodeURIComponent(versionId)}/pdf-preprocess`, {
      method: 'POST',
      body: JSON.stringify({ drawingScale }),
    });
  },

  getAiConfig(): Promise<AiRouterConfig> {
    return requestJson<AiRouterConfig>('/api/v1/ai/config');
  },

  updateAiConfig(
    payload: Partial<AiRouterConfig> & { clearApiKey?: boolean; projectId?: string }
  ): Promise<AiRouterConfig> {
    return requestJson<AiRouterConfig>('/api/v1/ai/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testAiConnection(draft?: Partial<AiRouterConfig>): Promise<AiConnectionProbeResult> {
    return requestJson<AiConnectionProbeResult>('/api/v1/ai/test', {
      method: 'POST',
      body: JSON.stringify(draft ?? {}),
    });
  },

  planAiIntent(payload: {
    projectId: string;
    prompt: string;
    drawingDigest?: AiDrawingContextDigest | null;
  }): Promise<AiPlanResponse> {
    return requestJson<AiPlanResponse>('/api/v1/ai/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
