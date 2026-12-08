/**
 * Central Pinia Store for CAD Studio
 * Connects all 8 Workspaces (M01..M08) with the Go + SQLite backend and live 2D/3D engines.
 */

import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import type {
  AiDrawingContextDigest,
  AnalysisTask,
  Artifact,
  ArtifactKind,
  AuditRecord,
  BusinessObject,
  CadCorrectionRecord,
  CadMeasurementRecord,
  CadPoint2D,
  Drawing,
  ExtractionCategory,
  ExtractionRule,
  ExtractionTemplate,
  Model,
  ProcessingJob,
  Project,
  Resource,
  ResourceVersion,
  SystemHealthStatus,
  WorkspaceId,
  WorkspaceSnapshot,
} from '@cad-studio/contracts';
import { parseDxfBufferHeadless } from '@cad-studio/cad-engine';
import {
  compareDrawings,
  extractBusinessObjectsFromDrawing,
  extractParametricConfigFromDrawing,
  type ParametricBuildingConfig,
} from '@cad-studio/geometry';
import type { Measure3DResult } from '@cad-studio/model-engine';
import { studioApi } from '../api/client';
import { arrayBufferToBase64, triggerBrowserDownload } from '../utils/export';

export const useStudioStore = defineStore('studio', () => {
  // Navigation & Global UI State
  const activeWorkspace = ref<WorkspaceId>('view');
  const m01Subpage = ref<
    'overview' | 'projects' | 'files' | 'versions' | 'jobs' | 'artifacts' | 'snapshots' | 'extensions' | 'settings' | 'deploy'
  >('overview');
  const theme = ref<'dark' | 'light'>('dark');
  const displayUnit = ref<'mm' | 'm'>('mm');
  const precision = ref<number>(2);
  const showGrid = ref<boolean>(true);

  const commandPaletteOpen = ref(false);
  const helpDialogOpen = ref(false);
  const uploadModalOpen = ref(false);
  const uploadTargetResourceId = ref<string>('');
  const toastMessage = ref('');
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Backend Catalog Entities
  const loading = ref(false);
  const health = ref<SystemHealthStatus | null>(null);
  const projects = ref<Project[]>([]);
  const activeProjectId = ref<string>('');
  const resources = ref<Resource[]>([]);
  const artifacts = ref<Artifact[]>([]);
  const jobs = ref<ProcessingJob[]>([]);
  const templates = ref<ExtractionTemplate[]>([]);
  const snapshots = ref<WorkspaceSnapshot[]>([]);
  const audits = ref<AuditRecord[]>([]);
  const serverSettings = ref<Record<string, unknown>>({});

  // Active 2D & 3D Resource Version Pointers
  const active2DVersionId = ref<string>('');
  const active3DVersionId = ref<string>('');

  // Live Engine Snapshots & Derived State
  const drawingCache = shallowRef<Record<string, Drawing>>({});
  const activeDrawing = computed<Drawing | null>(() =>
    active2DVersionId.value ? drawingCache.value[active2DVersionId.value] ?? null : null
  );
  const activeModel = shallowRef<Model | null>(null);

  const cursorWcs = ref<CadPoint2D>({ x: 0, y: 0 });
  const selectedCadEntityIds = ref<string[]>([]);
  const selectedModelNodeId = ref<string | null>(null);

  const measurements2DByVersion = ref<Record<string, CadMeasurementRecord[]>>({});
  const corrections2DByVersion = ref<Record<string, CadCorrectionRecord[]>>({});
  const measurements3D = ref<Measure3DResult[]>([]);

  // M04 Parsing State
  const activeTemplateId = ref<string>('TPL-SECURITY');
  const activeExtractionCategory = ref<ExtractionCategory>('device');
  const businessObjects = ref<BusinessObject[]>([]);
  const selectedBusinessObjectId = ref<string>('');

  // M05 Analysis State
  const compareBaseVersionId = ref<string>('');
  const compareTargetVersionId = ref<string>('');
  const currentAnalysis = ref<AnalysisTask | null>(null);

  // M06 Parametric Building State
  const parametricConfig = ref<ParametricBuildingConfig>(extractParametricConfigFromDrawing(null));

  // Computed Lookups
  const activeProject = computed<Project | null>(
    () => projects.value.find((p) => p.id === activeProjectId.value) ?? projects.value[0] ?? null
  );

  const drawingResources = computed<Resource[]>(() =>
    resources.value.filter((r) => r.kind === 'drawing_2d')
  );

  const modelResources = computed<Resource[]>(() =>
    resources.value.filter((r) => r.kind === 'model_3d')
  );

  const allVersionsFlat = computed<Array<{ resource: Resource; version: ResourceVersion }>>(() => {
    const out: Array<{ resource: Resource; version: ResourceVersion }> = [];
    for (const r of resources.value) {
      for (const v of r.versions ?? []) {
        out.push({ resource: r, version: v });
      }
    }
    return out;
  });

  const active2DEntry = computed(() =>
    allVersionsFlat.value.find((x) => x.version.id === active2DVersionId.value) ?? null
  );

  const active3DEntry = computed(() =>
    allVersionsFlat.value.find((x) => x.version.id === active3DVersionId.value) ?? null
  );

  const activeTemplate = computed<ExtractionTemplate | null>(
    () => templates.value.find((t) => t.id === activeTemplateId.value) ?? templates.value[0] ?? null
  );

  const activeMeasurements2D = computed<CadMeasurementRecord[]>(() =>
    active2DVersionId.value ? measurements2DByVersion.value[active2DVersionId.value] ?? [] : []
  );

  const activeCorrections2D = computed<CadCorrectionRecord[]>(() =>
    active2DVersionId.value ? corrections2DByVersion.value[active2DVersionId.value] ?? [] : []
  );

  function showToast(msg: string, durationMs = 2800): void {
    toastMessage.value = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage.value = '';
    }, durationMs);
  }

  async function bootstrap(): Promise<void> {
    loading.value = true;
    try {
      const [hlth, prjs, tpls, cfg] = await Promise.all([
        studioApi.getHealth(),
        studioApi.listProjects(),
        studioApi.listTemplates(),
        studioApi.getSettings(),
      ]);
      health.value = hlth;
      projects.value = prjs;
      templates.value = tpls;
      serverSettings.value = cfg;

      if (cfg.theme === 'light' || cfg.theme === 'dark') theme.value = cfg.theme;
      if (cfg.defaultUnit === 'm' || cfg.defaultUnit === 'mm') displayUnit.value = cfg.defaultUnit;
      if (typeof cfg.precision === 'number') precision.value = cfg.precision;

      if (tpls.length > 0 && !tpls.some((t) => t.id === activeTemplateId.value)) {
        activeTemplateId.value = tpls[0].id;
      }

      if (prjs.length > 0) {
        const firstActive = prjs.find((p) => p.status === 'active') ?? prjs[0];
        await selectProject(firstActive.id);
      }
    } catch (err) {
      showToast(`初始化连接后端失败: ${err instanceof Error ? err.message : String(err)}`, 4500);
    } finally {
      loading.value = false;
    }
  }

  async function refreshHealth(): Promise<void> {
    try {
      health.value = await studioApi.getHealth();
    } catch {
      // Ignore transient refresh errors
    }
  }

  async function selectProject(projectId: string): Promise<void> {
    activeProjectId.value = projectId;
    const [resList, artList, jobList, snapList, audList] = await Promise.all([
      studioApi.listResources(projectId),
      studioApi.listArtifacts(projectId),
      studioApi.listJobs(projectId),
      studioApi.listSnapshots(projectId),
      studioApi.listAudits(projectId),
    ]);
    resources.value = resList;
    artifacts.value = artList;
    jobs.value = jobList;
    snapshots.value = snapList;
    audits.value = audList;

    // Default active 2D drawing (prefer a ready DXF resource)
    const dxfRes =
      resList.find((r) => r.kind === 'drawing_2d' && r.format === 'DXF') ??
      resList.find((r) => r.kind === 'drawing_2d');
    active2DVersionId.value = dxfRes?.currentVersionId ?? '';

    // Default active 3D model (prefer IFC or GLB or STEP)
    const mdlRes =
      resList.find((r) => r.kind === 'model_3d' && r.format === 'IFC') ??
      resList.find((r) => r.kind === 'model_3d');
    active3DVersionId.value = mdlRes?.currentVersionId ?? '';

    // Setup M05 version diff defaults if a drawing resource has >=2 versions
    const multiVerRes = resList.find((r) => r.kind === 'drawing_2d' && (r.versions?.length ?? 0) >= 2);
    if (multiVerRes?.versions && multiVerRes.versions.length >= 2) {
      const sorted = [...multiVerRes.versions].sort((a, b) => a.versionNo - b.versionNo);
      compareBaseVersionId.value = sorted[0].id;
      compareTargetVersionId.value = sorted[sorted.length - 1].id;
    } else {
      const dxfVersions = resList
        .filter((r) => r.kind === 'drawing_2d' && r.format === 'DXF')
        .flatMap((r) => r.versions ?? []);
      compareBaseVersionId.value = dxfVersions[0]?.id ?? '';
      compareTargetVersionId.value = dxfVersions[1]?.id ?? dxfVersions[0]?.id ?? '';
    }
    currentAnalysis.value = null;

    if (active2DVersionId.value) {
      await loadPersistedBusinessObjects(active2DVersionId.value);
    } else {
      businessObjects.value = [];
    }
  }

  async function refreshProjectData(): Promise<void> {
    if (!activeProjectId.value) return;
    const pid = activeProjectId.value;
    const [prjs, resList, artList, jobList, snapList, audList, hlth] = await Promise.all([
      studioApi.listProjects(),
      studioApi.listResources(pid),
      studioApi.listArtifacts(pid),
      studioApi.listJobs(pid),
      studioApi.listSnapshots(pid),
      studioApi.listAudits(pid),
      studioApi.getHealth(),
    ]);
    projects.value = prjs;
    resources.value = resList;
    artifacts.value = artList;
    jobs.value = jobList;
    snapshots.value = snapList;
    audits.value = audList;
    health.value = hlth;
  }

  function registerParsedDrawing(drawing: Drawing): void {
    drawingCache.value = {
      ...drawingCache.value,
      [drawing.resourceVersionId]: drawing,
    };
    if (drawing.resourceVersionId === active2DVersionId.value) {
      parametricConfig.value = extractParametricConfigFromDrawing(
        drawing,
        activeCorrections2D.value
      );
    }
  }

  async function ensureDrawingParsedHeadless(versionId: string): Promise<Drawing> {
    if (drawingCache.value[versionId]) {
      return drawingCache.value[versionId];
    }
    const entry = allVersionsFlat.value.find((x) => x.version.id === versionId);
    if (!entry) {
      throw new Error('未找到目标图纸版本');
    }
    if (entry.version.parseStatus === 'requires_converter') {
      throw new Error(`版本 ${entry.version.fileName} 为未转换的原始 DWG，请配置外部转换器或选择 DXF/矢量PDF 版本`);
    }
    if (entry.version.parseStatus === 'raster_pdf_unsupported') {
      throw new Error(`版本 ${entry.version.fileName} 为扫描位图或加密 PDF，系统拒绝伪造矢量 CAD 坐标`);
    }
    const buf = await studioApi.fetchVersionBuffer(versionId, true);
    const fmtUpper = entry.version.format.toUpperCase();
    const parsed = await parseDxfBufferHeadless(entry.version.fileName, buf, {
      resourceId: entry.resource.id,
      resourceVersionId: entry.version.id,
      fileType: fmtUpper === 'PDF' ? 'PDF' : fmtUpper === 'DWG' ? 'DWG' : 'DXF',
    });
    registerParsedDrawing(parsed);
    return parsed;
  }

  function invalidateDrawingCache(versionId: string): void {
    if (!drawingCache.value[versionId]) return;
    const next = { ...drawingCache.value };
    delete next[versionId];
    drawingCache.value = next;
  }

  async function recalibratePdfScale(versionId: string, drawingScale: number): Promise<ResourceVersion | null> {
    try {
      const ver = await studioApi.reprocessPdfVersion(versionId, drawingScale);
      invalidateDrawingCache(versionId);
      await refreshProjectData();
      showToast(`已按 1:${drawingScale} 重新标定矢量 PDF 派生坐标（原始 PDF 保持只读不可变）`);
      return ver;
    } catch (err) {
      showToast(`PDF 比例标定失败: ${err instanceof Error ? err.message : String(err)}`, 4200);
      return null;
    }
  }

  async function triggerDwgOnDemandConvert(versionId: string): Promise<ResourceVersion | null> {
    try {
      const ver = await studioApi.convertDwgVersion(versionId);
      invalidateDrawingCache(versionId);
      await refreshProjectData();
      showToast(`已通过进程隔离转换器生成派生 DXF: ${ver.fileName}`);
      return ver;
    } catch (err) {
      showToast(`外挂 DWG 转换失败: ${err instanceof Error ? err.message : String(err)}`, 4500);
      return null;
    }
  }

  async function buildActiveDrawingDigest(): Promise<AiDrawingContextDigest | null> {
    if (!active2DVersionId.value) return null;
    try {
      const drw = await ensureDrawingParsedHeadless(active2DVersionId.value);
      const scale = drw.coordinateSystem.unitToMeterScale || 0.001;
      const spanX = Number(((drw.extents.maxX - drw.extents.minX) * scale).toFixed(2));
      const spanY = Number(((drw.extents.maxY - drw.extents.minY) * scale).toFixed(2));
      const sampleTexts = drw.entities
        .filter((e) => (e.type === 'TEXT' || e.type === 'MTEXT') && e.text)
        .slice(0, 10)
        .map((e) => e.text!);
      const multiVer = Boolean(active2DEntry.value && (active2DEntry.value.resource.versions?.length ?? 0) >= 2);
      return {
        resourceVersionId: drw.resourceVersionId,
        fileName: drw.fileName,
        fileType: drw.fileType,
        unit: drw.coordinateSystem.unit,
        calibrated: drw.coordinateSystem.calibrated,
        spanMeters: [spanX, spanY],
        entityCount: drw.entityCount,
        layers: drw.layers.slice(0, 24).map((l) => ({
          name: l.name,
          entityCount: l.entityCount,
          role: l.semanticRole ?? 'unassigned',
        })),
        blocks: drw.blockDefinitions.slice(0, 20).map((b) => ({
          name: b.name,
          count: b.instanceCount,
          tags: b.attributeTags,
        })),
        sampleTexts,
        hasMultiVersions: multiVer,
      };
    } catch {
      return null;
    }
  }

  async function openResourceVersion(resource: Resource, versionId?: string, switchTab = true): Promise<void> {
    const vid = versionId ?? resource.currentVersionId;
    if (resource.kind === 'drawing_2d') {
      active2DVersionId.value = vid;
      selectedCadEntityIds.value = [];
      await loadPersistedBusinessObjects(vid);
      if (switchTab && !['view', 'industry', 'compare', 'build'].includes(activeWorkspace.value)) {
        activeWorkspace.value = 'view';
      }
    } else if (resource.kind === 'model_3d') {
      active3DVersionId.value = vid;
      selectedModelNodeId.value = null;
      if (switchTab) {
        activeWorkspace.value = '3d';
      }
    }
  }

  async function uploadEngineeringFile(
    file: File,
    opts?: { resourceId?: string; name?: string; versionLabel?: string; pdfScale?: number; autoOpen?: boolean }
  ): Promise<{ resource: Resource; version: ResourceVersion } | null> {
    if (!activeProjectId.value) {
      showToast('请先创建或选择一个工程');
      return null;
    }
    try {
      const res = await studioApi.uploadResource(activeProjectId.value, file, opts);
      await refreshProjectData();
      showToast(`已不可变入库: ${res.version.fileName} (${res.version.versionLabel} · SHA-256 已校验)`);
      if (opts?.autoOpen !== false) {
        await openResourceVersion(res.resource, res.version.id, true);
      }
      return res;
    } catch (err) {
      showToast(`上传失败: ${err instanceof Error ? err.message : String(err)}`, 4500);
      return null;
    }
  }

  async function loadPersistedBusinessObjects(versionId: string): Promise<void> {
    try {
      businessObjects.value = await studioApi.listBusinessObjects(versionId);
      selectedBusinessObjectId.value = businessObjects.value[0]?.id ?? '';
    } catch {
      businessObjects.value = [];
    }
  }

  async function runRuleExtraction(
    category?: ExtractionCategory,
    customOverrides?: Partial<ExtractionRule>
  ): Promise<BusinessObject[]> {
    if (!active2DVersionId.value || !activeProjectId.value) {
      showToast('请先选择有效的二维 DXF 图纸');
      return [];
    }
    const tpl = activeTemplate.value;
    if (!tpl) {
      showToast('未加载解析规则模板');
      return [];
    }
    const targetCat = category ?? activeExtractionCategory.value;
    activeExtractionCategory.value = targetCat;

    const drawing = await ensureDrawingParsedHeadless(active2DVersionId.value);
    const extracted = extractBusinessObjectsFromDrawing(
      drawing,
      activeProjectId.value,
      tpl,
      targetCat,
      customOverrides
    );

    const saved = await studioApi.saveBusinessObjects(active2DVersionId.value, targetCat, extracted);
    businessObjects.value = saved;
    selectedBusinessObjectId.value = saved.find((o) => o.category === targetCat)?.id ?? saved[0]?.id ?? '';

    await studioApi.createJob(activeProjectId.value, {
      jobType: 'extract_ledger',
      name: `图纸规则提取 (${tpl.name} · ${targetCat})`,
      inputRefs: [active2DVersionId.value],
      parameters: { templateId: tpl.id, category: targetCat, customOverrides: customOverrides ?? {} },
      status: 'succeeded',
      progress: 100,
      summary: `从 ${drawing.fileName} 提取 ${extracted.length} 条 ${targetCat} 记录`,
    });
    await refreshProjectData();
    showToast(`规则解析完成：提取到 ${extracted.length} 条记录`);
    return extracted;
  }

  async function updateBusinessObjectReview(
    objectId: string,
    reviewState: 'pending' | 'confirmed' | 'ignored',
    overrides?: { code?: string; name?: string }
  ): Promise<void> {
    if (!active2DVersionId.value) return;
    const updated = businessObjects.value.map((obj) => {
      if (obj.id !== objectId) return obj;
      const nextCode = overrides?.code !== undefined ? overrides.code : obj.code;
      const nextName = overrides?.name !== undefined ? overrides.name : obj.name;
      return {
        ...obj,
        code: nextCode,
        name: nextName,
        reviewState,
        attributes: {
          ...obj.attributes,
          code: nextCode,
          name: nextName,
        },
        manualOverrides: {
          ...(obj.manualOverrides ?? {}),
          ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
          ...(overrides?.name !== undefined ? { name: overrides.name } : {}),
        },
        issues: nextCode ? obj.issues.filter((i) => i !== '缺少邻近编号') : obj.issues,
        updatedAt: new Date().toISOString(),
      };
    });
    businessObjects.value = await studioApi.saveBusinessObjects(active2DVersionId.value, '', updated);
  }

  async function confirmAllCurrentCategoryObjects(): Promise<void> {
    if (!active2DVersionId.value) return;
    const cat = activeExtractionCategory.value;
    const updated = businessObjects.value.map((obj) =>
      obj.category === cat && obj.reviewState === 'pending'
        ? { ...obj, reviewState: 'confirmed' as const, updatedAt: new Date().toISOString() }
        : obj
    );
    businessObjects.value = await studioApi.saveBusinessObjects(active2DVersionId.value, '', updated);
    showToast('已批量确认当前分类全部待校核记录');
  }

  async function runVersionDiffAnalysis(toleranceMm = 20): Promise<AnalysisTask | null> {
    if (!activeProjectId.value || !compareBaseVersionId.value || !compareTargetVersionId.value) {
      showToast('请选择基准版本与对比版本');
      return null;
    }
    try {
      const [baseDrw, cmpDrw] = await Promise.all([
        ensureDrawingParsedHeadless(compareBaseVersionId.value),
        ensureDrawingParsedHeadless(compareTargetVersionId.value),
      ]);
      const task = compareDrawings(activeProjectId.value, baseDrw, cmpDrw, toleranceMm);
      currentAnalysis.value = task;

      await studioApi.createJob(activeProjectId.value, {
        jobType: 'compare_drawings',
        name: `图纸差异对比 (${baseDrw.fileName} vs ${cmpDrw.fileName})`,
        inputRefs: [compareBaseVersionId.value, compareTargetVersionId.value],
        parameters: { toleranceMm },
        status: 'succeeded',
        progress: 100,
        summary: `新增 ${task.summary.addedCount} · 修改 ${task.summary.modifiedCount} · 删除 ${task.summary.deletedCount} · 质量问题 ${task.summary.qualityIssueCount}`,
      });
      await refreshProjectData();
      showToast(
        `对比完成：新增 ${task.summary.addedCount} / 修改 ${task.summary.modifiedCount} / 删除 ${task.summary.deletedCount}`
      );
      return task;
    } catch (err) {
      showToast(`图纸对比失败: ${err instanceof Error ? err.message : String(err)}`, 4500);
      return null;
    }
  }

  function addMeasurement2D(record: CadMeasurementRecord): void {
    if (!active2DVersionId.value) return;
    const vid = active2DVersionId.value;
    measurements2DByVersion.value = {
      ...measurements2DByVersion.value,
      [vid]: [record, ...(measurements2DByVersion.value[vid] ?? [])],
    };
  }

  function clearMeasurements2D(): void {
    if (!active2DVersionId.value) return;
    measurements2DByVersion.value = {
      ...measurements2DByVersion.value,
      [active2DVersionId.value]: [],
    };
  }

  function addCorrection2D(record: CadCorrectionRecord): void {
    if (!active2DVersionId.value) return;
    const vid = active2DVersionId.value;
    const nextList = [record, ...(corrections2DByVersion.value[vid] ?? [])];
    corrections2DByVersion.value = {
      ...corrections2DByVersion.value,
      [vid]: nextList,
    };
    if (activeDrawing.value) {
      parametricConfig.value = extractParametricConfigFromDrawing(activeDrawing.value, nextList);
    }
  }

  function clearCorrections2D(): void {
    if (!active2DVersionId.value) return;
    corrections2DByVersion.value = {
      ...corrections2DByVersion.value,
      [active2DVersionId.value]: [],
    };
  }

  async function archiveAndDownloadArtifact(opts: {
    name: string;
    artifactKind: ArtifactKind;
    format: string;
    mimeType: string;
    reviewScope: 'confirmed_only' | 'all_candidates' | 'raw';
    recordCount: number;
    sourceVersionIds: string[];
    ruleVersion?: string;
    content: string | ArrayBuffer;
    downloadNow?: boolean;
  }): Promise<Artifact | null> {
    if (!activeProjectId.value) return null;
    try {
      const isBinary = opts.content instanceof ArrayBuffer;
      const art = await studioApi.createArtifact(activeProjectId.value, {
        name: opts.name,
        artifactKind: opts.artifactKind,
        format: opts.format,
        mimeType: opts.mimeType,
        reviewScope: opts.reviewScope,
        recordCount: opts.recordCount,
        sourceVersionIds: opts.sourceVersionIds,
        ruleVersion: opts.ruleVersion,
        contentText: isBinary ? undefined : (opts.content as string),
        contentBase64: isBinary ? arrayBufferToBase64(opts.content as ArrayBuffer) : undefined,
      });
      if (opts.downloadNow !== false) {
        triggerBrowserDownload(opts.name, opts.content, opts.mimeType);
      }
      await refreshProjectData();
      showToast(`已生成并归档成果: ${opts.name}`);
      return art;
    } catch (err) {
      showToast(`成果归档失败: ${err instanceof Error ? err.message : String(err)}`, 4500);
      return null;
    }
  }

  async function saveWorkspaceSnapshot(customName?: string): Promise<void> {
    if (!activeProjectId.value) return;
    const snapName =
      customName?.trim() ||
      `${activeWorkspace.value.toUpperCase()} 工作区快照 (${new Date().toLocaleTimeString('zh-CN', { hour12: false })})`;
    await studioApi.createSnapshot(activeProjectId.value, {
      name: snapName,
      activeWorkspace: activeWorkspace.value,
      activeResourceVersionId: active2DVersionId.value,
      activeModelVersionId: active3DVersionId.value,
      viewState: {
        selectedCadEntityIds: selectedCadEntityIds.value,
        selectedModelNodeId: selectedModelNodeId.value,
        activeTemplateId: activeTemplateId.value,
        activeExtractionCategory: activeExtractionCategory.value,
      },
      preferences: {
        theme: theme.value,
        unit: displayUnit.value,
        precision: precision.value,
        showGrid: showGrid.value,
      },
    });
    await refreshProjectData();
    showToast(`已保存工作区快照: ${snapName}`);
  }

  async function restoreWorkspaceSnapshot(snap: WorkspaceSnapshot): Promise<void> {
    theme.value = snap.preferences.theme || 'dark';
    displayUnit.value = snap.preferences.unit || 'mm';
    precision.value = snap.preferences.precision ?? 2;
    showGrid.value = snap.preferences.showGrid ?? true;
    if (snap.activeResourceVersionId) active2DVersionId.value = snap.activeResourceVersionId;
    if (snap.activeModelVersionId) active3DVersionId.value = snap.activeModelVersionId;
    activeWorkspace.value = snap.activeWorkspace;
    showToast(`已恢复工作区快照: ${snap.name}`);
  }

  async function persistPreferences(): Promise<void> {
    const next = {
      ...serverSettings.value,
      theme: theme.value,
      defaultUnit: displayUnit.value,
      precision: precision.value,
    };
    serverSettings.value = await studioApi.putSettings(next);
    showToast('系统设置已持久化保存');
  }

  return {
    activeWorkspace,
    m01Subpage,
    theme,
    displayUnit,
    precision,
    showGrid,
    commandPaletteOpen,
    helpDialogOpen,
    uploadModalOpen,
    uploadTargetResourceId,
    toastMessage,
    loading,
    health,
    projects,
    activeProjectId,
    activeProject,
    resources,
    drawingResources,
    modelResources,
    allVersionsFlat,
    artifacts,
    jobs,
    templates,
    snapshots,
    audits,
    serverSettings,
    active2DVersionId,
    active3DVersionId,
    active2DEntry,
    active3DEntry,
    drawingCache,
    activeDrawing,
    activeModel,
    cursorWcs,
    selectedCadEntityIds,
    selectedModelNodeId,
    measurements3D,
    activeMeasurements2D,
    activeCorrections2D,
    activeTemplateId,
    activeTemplate,
    activeExtractionCategory,
    businessObjects,
    selectedBusinessObjectId,
    compareBaseVersionId,
    compareTargetVersionId,
    currentAnalysis,
    parametricConfig,
    showToast,
    bootstrap,
    refreshHealth,
    selectProject,
    refreshProjectData,
    registerParsedDrawing,
    ensureDrawingParsedHeadless,
    invalidateDrawingCache,
    recalibratePdfScale,
    triggerDwgOnDemandConvert,
    buildActiveDrawingDigest,
    openResourceVersion,
    uploadEngineeringFile,
    loadPersistedBusinessObjects,
    runRuleExtraction,
    updateBusinessObjectReview,
    confirmAllCurrentCategoryObjects,
    runVersionDiffAnalysis,
    addMeasurement2D,
    clearMeasurements2D,
    addCorrection2D,
    clearCorrections2D,
    archiveAndDownloadArtifact,
    saveWorkspaceSnapshot,
    restoreWorkspaceSnapshot,
    persistPreferences,
  };
});
