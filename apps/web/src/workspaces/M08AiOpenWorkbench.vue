<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type {
  AiConnectionProbeResult,
  AiPlanResponse,
  AiQualityGateItem,
  AiRouterConfig,
  ExtractionCategory,
} from '@cad-studio/contracts';
import {
  autoRepairParametricConfig,
  buildDefaultMasterplanSurround,
  evaluateParametricModelQuality,
  exportParametricBuildingGlb,
  extractBusinessObjectsFromDrawing,
  extractParametricConfigFromDrawing,
  type ParametricBuildingConfig,
  type ParametricRoofType,
} from '@cad-studio/geometry';
import { studioApi, type McpToolSpec } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { formatBytes, formatShortTime } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const subMode = ref<'assistant' | 'gateway' | 'skills' | 'mcp' | 'audits'>('assistant');

interface AssistantTurn {
  id: string;
  role: 'user' | 'assistant';
  title: string;
  body: string;
  evidence: string[];
  timestamp: string;
  routerBadge?: string;
  qualityScore?: number;
  qualityGates?: AiQualityGateItem[];
}

interface PendingConfirmAction {
  toolName: string;
  title: string;
  effect: 'write_derived' | 'export_file';
  routerSourceLabel: string;
  qualityScore: number;
  blocked?: boolean;
  qualityGates: AiQualityGateItem[];
  dryRunSummary: string;
  params: Record<string, unknown>;
  execute: () => Promise<{ summary: string; evidenceIds: string[] }>;
}

const chatInput = ref('');
const planning = ref(false);
const turns = ref<AssistantTurn[]>([
  {
    id: 'WELCOME',
    role: 'assistant',
    title: '图纸锚定型 AI 意图规划器 + 五重确定性质量门禁',
    body: '支持本地离线确定性路由、内网私有化模型 (Ollama/vLLM) 与外网公有云 OpenAI 兼容接口 (DeepSeek/Qwen/OpenAI)。所有规划自动注入当前图纸真实图层/图块摘要，并经 Schema 契约、图层真实性核验、物理量纲纠偏、三维几何闭合质检与沙箱试算五重门禁把关，绝不凭空编造工程数据。',
    evidence: ['五重生成质量门禁开启', '写/导出强制沙箱预检确认'],
    timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
  },
]);

const pendingConfirmation = ref<PendingConfirmAction | null>(null);

// AI Gateway & Quality Strategy State
const aiConfig = ref<AiRouterConfig>({
  mode: 'hybrid_auto',
  networkScope: 'intranet',
  providerPreset: 'ollama_local',
  baseUrl: '',
  model: 'qwen2.5-coder:14b',
  hasApiKey: false,
  apiKeyMasked: '',
  temperature: 0.1,
  timeoutSec: 20,
  minQualityScore: 80,
});
const apiKeyDraft = ref('');
const savingConfig = ref(false);
const probing = ref(false);
const probeResult = ref<AiConnectionProbeResult | null>(null);

// MCP HTTP Debugger State
const mcpProtocol = ref('cad-studio-mcp-http/v1');
const mcpTools = ref<McpToolSpec[]>([]);
const selectedMcpTool = ref('list_project_resources');
const mcpArgsJson = ref('{}');
const mcpOutputJson = ref('');

// Skill Pipeline State
const skillStepsLog = ref<Array<{ step: string; status: string; detail: string }>>([]);

const quickPrompts = [
  '统计当前激活图纸的图层数量、图元分类与图块实例（只读确定性查询）',
  '按安防模板提取当前图纸监控摄像机台账（含沙箱预检与人工确认）',
  '对比一层安防平面图 V1 与 V2 的差异与几何质量问题',
  '建一个 5 层双坡 24 度斜屋顶、带弧形玻璃幕墙和总图道路的参数化 GLB 模型',
];

const activeContextSummary = computed(() => ({
  project: store.activeProject?.name ?? '未选择',
  active2D: store.active2DEntry?.version.fileName ?? '无',
  active2DFormat: store.active2DEntry?.version.format ?? '-',
  active3D: store.active3DEntry?.version.fileName ?? '无',
  persistedBusinessObjects: store.businessObjects.length,
  artifactsCount: store.artifacts.length,
  aiModeLabel:
    aiConfig.value.mode === 'deterministic_only'
      ? '纯本地确定性 (离线)'
      : aiConfig.value.mode === 'llm_strict'
        ? `严格大模型 (${aiConfig.value.networkScope})`
        : aiConfig.value.baseUrl
          ? `混合质量门禁 (${aiConfig.value.model})`
          : '混合路由 (当前本地确定性生效)',
}));

function applyProviderPreset(preset: AiRouterConfig['providerPreset']) {
  aiConfig.value.providerPreset = preset;
  if (preset === 'ollama_local') {
    aiConfig.value.networkScope = 'intranet';
    aiConfig.value.baseUrl = 'http://127.0.0.1:11434/v1';
    aiConfig.value.model = 'qwen2.5-coder:14b';
  } else if (preset === 'vllm_intranet') {
    aiConfig.value.networkScope = 'intranet';
    aiConfig.value.baseUrl = 'http://127.0.0.1:8000/v1';
    aiConfig.value.model = 'Qwen2.5-Coder-32B-Instruct';
  } else if (preset === 'deepseek') {
    aiConfig.value.networkScope = 'external';
    aiConfig.value.baseUrl = 'https://api.deepseek.com/v1';
    aiConfig.value.model = 'deepseek-chat';
  } else if (preset === 'qwen_dashscope') {
    aiConfig.value.networkScope = 'external';
    aiConfig.value.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    aiConfig.value.model = 'qwen-plus';
  } else if (preset === 'openai') {
    aiConfig.value.networkScope = 'external';
    aiConfig.value.baseUrl = 'https://api.openai.com/v1';
    aiConfig.value.model = 'gpt-4o-mini';
  }
}

async function loadAiRouterConfig() {
  try {
    aiConfig.value = await studioApi.getAiConfig();
  } catch {
    // Non-fatal
  }
}

async function saveAiRouterConfig(clearApiKey = false) {
  savingConfig.value = true;
  try {
    const saved = await studioApi.updateAiConfig({
      ...aiConfig.value,
      apiKey: clearApiKey ? '' : apiKeyDraft.value.trim() || undefined,
      clearApiKey,
      projectId: store.activeProjectId || undefined,
    });
    aiConfig.value = saved;
    apiKeyDraft.value = '';
    await store.refreshProjectData();
    store.showToast('已保存 AI 意图路由网关与质量门禁配置');
  } catch (err) {
    store.showToast(`保存配置失败: ${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    savingConfig.value = false;
  }
}

async function runConnectionProbe() {
  probing.value = true;
  probeResult.value = null;
  try {
    probeResult.value = await studioApi.testAiConnection({
      ...aiConfig.value,
      apiKey: apiKeyDraft.value.trim() || undefined,
    });
  } catch (err) {
    probeResult.value = {
      reachable: false,
      networkScope: aiConfig.value.networkScope,
      latencyMs: 0,
      structuredJsonOk: false,
      modelEcho: aiConfig.value.model,
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    probing.value = false;
  }
}

function formatRouterBadge(plan: AiPlanResponse): string {
  if (plan.source === 'llm_grounded') {
    return `LLM 图纸锚定 (${plan.networkScope === 'external' ? '外网API' : '内网模型'}: ${plan.modelUsed} · ${plan.latencyMs}ms)`;
  }
  if (plan.source === 'deterministic_fallback') {
    return `质量门禁自动降级兜底 (本地确定性引擎 · ${plan.latencyMs}ms)`;
  }
  return '本地离线确定性路由器 (0 外部调用)';
}

function applyPlanParamsToParametricConfig(
  baseCfg: ParametricBuildingConfig,
  params: Record<string, unknown>
): ParametricBuildingConfig {
  const draft: ParametricBuildingConfig = JSON.parse(JSON.stringify(baseCfg)) as ParametricBuildingConfig;
  const targetFloors = Math.max(1, Math.min(30, Number(params.floorCount ?? draft.floors.length) || 4));
  const floorH = Number(params.floorHeightM ?? 3.6) || 3.6;
  const wallThick = Number(params.wallThicknessM ?? 0.24) || 0.24;
  const slabThick = draft.floors[0]?.slabThicknessM ?? 0.22;

  draft.floors = Array.from({ length: targetFloors }, (_, idx) => ({
    id: `F${String(idx + 1).padStart(2, '0')}`,
    name: idx === 0 ? '1F 首层' : `${idx + 1}F 标准层`,
    heightM: floorH,
    wallHeightM: Number(Math.max(2.0, floorH - slabThick).toFixed(2)),
    slabThicknessM: slabThick,
    wallThicknessM: wallThick,
    visible: true,
  }));

  if (params.facadeStyle === 'curtain_wall' || params.facadeStyle === 'ribbon_window' || params.facadeStyle === 'concrete') {
    draft.facadeStyle = params.facadeStyle;
  }
  if (params.roofType === 'flat' || params.roofType === 'gable' || params.roofType === 'hip' || params.roofType === 'shed') {
    draft.roofType = params.roofType as ParametricRoofType;
  }
  if (typeof params.roofPitchDeg === 'number') {
    draft.roofPitchDeg = params.roofPitchDeg;
  }
  const bulge = Number(params.curvedArcBulge ?? 0);
  if (Math.abs(bulge) > 0.01 && draft.walls.length > 0) {
    const frontWall = draft.walls.find((w) => w.exterior) ?? draft.walls[0];
    frontWall.bulge = bulge;
    frontWall.isCurtain = true;
  }
  if (typeof params.siteEnabled === 'boolean') {
    draft.siteEnabled = params.siteEnabled;
  }
  if (draft.siteEnabled && (!draft.roads?.length || !draft.plots?.length)) {
    const site = buildDefaultMasterplanSurround(draft.walls);
    draft.plots = site.plots;
    draft.roads = site.roads;
  }
  if (typeof params.roadWidthM === 'number' && draft.roads) {
    for (const r of draft.roads) {
      r.widthM = params.roadWidthM;
    }
  }
  return draft;
}

async function handleSendPrompt(preset?: string) {
  const prompt = (preset ?? chatInput.value).trim();
  if (!prompt || !store.activeProjectId) return;
  chatInput.value = '';

  const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  turns.value.push({
    id: `U-${Date.now()}`,
    role: 'user',
    title: '工程师指令',
    body: prompt,
    evidence: [],
    timestamp: nowStr,
  });

  planning.value = true;
  try {
    const digest = await store.buildActiveDrawingDigest();
    const plan = await studioApi.planAiIntent({
      projectId: store.activeProjectId,
      prompt,
      drawingDigest: digest,
    });
    const badge = formatRouterBadge(plan);

    // 1. Write-derived extraction tools (Device / Space) -> Dry-Run Pre-Check + Mandatory Human Confirmation
    if (
      plan.toolName === 'run_deterministic_device_extraction' ||
      plan.toolName === 'run_deterministic_space_extraction'
    ) {
      const cat: ExtractionCategory =
        plan.toolName === 'run_deterministic_space_extraction' ? 'space' : 'device';
      const layerPattern = String(plan.validatedParams.layerPattern ?? '*');
      const blockPattern = String(plan.validatedParams.blockPattern ?? '');
      const labelRadiusM = Number(plan.validatedParams.labelRadiusM ?? 2.0);

      // Gate 4 & 5: Non-mutating deterministic dry-run preview before touching SQLite
      let dryRunSummary = '待执行确定性几何提取';
      const gates = [...plan.qualityGates];
      if (store.active2DVersionId && store.activeTemplate) {
        try {
          const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
          const previewList = extractBusinessObjectsFromDrawing(drw, store.activeProjectId, store.activeTemplate, cat, {
            layerPattern,
            blockPattern,
            labelRadiusM,
          });
          const warnCount = previewList.filter((o) => o.issues.length > 0).length;
          dryRunSummary = `沙箱试算通过：在图纸 ${drw.fileName} 实测匹配 ${previewList.length} 条${cat === 'space' ? '空间区域' : '设备点位'}记录（其中待人工复核告警 ${warnCount} 条）。`;
          gates.push({
            gate: 'dry_run',
            label: 'Gate 4 · 沙箱无副作用预检 (Dry-Run)',
            status: previewList.length > 0 ? 'pass' : 'warn',
            detail: dryRunSummary,
          });
        } catch (e) {
          dryRunSummary = `当前激活图纸无法直接预检: ${e instanceof Error ? e.message : String(e)}`;
        }
      }

      const params = {
        resourceVersionId: store.active2DVersionId,
        fileName: store.active2DEntry?.version.fileName,
        templateId: store.activeTemplateId,
        category: cat,
        layerPattern,
        ...(cat === 'device' ? { blockPattern, labelRadiusM } : {}),
      };

      pendingConfirmation.value = {
        toolName: plan.toolName,
        title: plan.intentSummary,
        effect: 'write_derived',
        routerSourceLabel: badge,
        qualityScore: plan.qualityScore,
        qualityGates: gates,
        dryRunSummary,
        params,
        execute: async () => {
          const list = await store.runRuleExtraction(cat, {
            layerPattern,
            blockPattern,
            labelRadiusM,
          });
          const handles = list.flatMap((o) => o.sources.map((s) => `#${s.rawHandle}`)).slice(0, 10);
          turns.value.push({
            id: `A-${Date.now()}`,
            role: 'assistant',
            title: `已确认执行：${plan.intentSummary}`,
            body: `从图纸 ${store.active2DEntry?.version.fileName} 确定性提取 ${list.length} 条记录，已写入待校核业务台账。`,
            evidence: handles,
            timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            routerBadge: badge,
            qualityScore: plan.qualityScore,
            qualityGates: gates,
          });
          return {
            summary: `提取并持久化 ${list.length} 条 ${cat} 候选记录`,
            evidenceIds: handles,
          };
        },
      };
      return;
    }

    // 2. Parametric 3D GLB Generation -> Gate 4 (3D Geometry Quality & Auto-Repair) + Gate 5 (Dry-Run Confirmation)
    if (plan.toolName === 'configure_and_export_parametric_glb') {
      let baseCfg = store.parametricConfig;
      if (store.active2DVersionId) {
        try {
          const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
          baseCfg = extractParametricConfigFromDrawing(drw, store.activeCorrections2D);
        } catch {
          // Use existing config
        }
      }
      const rawDraft = applyPlanParamsToParametricConfig(baseCfg, plan.validatedParams);
      const { config: repairedCfg, fixesApplied } = autoRepairParametricConfig(rawDraft);
      const modelReport = evaluateParametricModelQuality(repairedCfg);

      const isBlockedModel = modelReport.grade === 'BLOCKED' || modelReport.metrics.nanVertexCount > 0 || modelReport.metrics.meshCount === 0;
      const gates: AiQualityGateItem[] = [
        ...plan.qualityGates,
        {
          gate: 'geometry_closure',
          label: 'Gate 4 · 三维几何闭合、洞口碰撞与三角网格质检',
          status: isBlockedModel
            ? 'fail'
            : fixesApplied.length > 0
              ? 'auto_fixed'
              : modelReport.passed
                ? 'pass'
                : 'warn',
          detail: `三维质检评分 ${modelReport.score}/100 (${modelReport.grade}) · 构件网格 ${modelReport.metrics.meshCount} 个 / ${modelReport.metrics.triangleCount} 三角面 / ${modelReport.metrics.nanVertexCount} NaN 顶点 · 包络 ${modelReport.metrics.bboxMeters.join('×')}m${fixesApplied.length ? `（已自动修复 ${fixesApplied.length} 项：${fixesApplied.join('；')}）` : ''}`,
        },
      ];
      const combinedScore = Math.round((plan.qualityScore + modelReport.score) / 2);
      const visibleFloors = repairedCfg.floors.filter((f) => f.visible).length;

      const previewParams = {
        sourceFileName: repairedCfg.sourceFileName,
        floorCount: visibleFloors,
        floorHeightM: repairedCfg.floors[0]?.heightM ?? 3.6,
        facadeStyle: repairedCfg.facadeStyle,
        roofType: repairedCfg.roofType ?? 'flat',
        roofPitchDeg: repairedCfg.roofPitchDeg ?? 0,
        curvedWallCount: modelReport.metrics.curvedWallCount,
        siteEnabled: Boolean(repairedCfg.siteEnabled),
        roadCount: modelReport.metrics.roadCount,
        plotCount: modelReport.metrics.plotCount,
        geometryQualityGrade: `${modelReport.grade} (${modelReport.score}/100)`,
        meshAndTriangles: `${modelReport.metrics.meshCount} meshes / ${modelReport.metrics.triangleCount} tris`,
      };

      pendingConfirmation.value = {
        toolName: plan.toolName,
        title: plan.intentSummary,
        effect: 'export_file',
        routerSourceLabel: badge,
        qualityScore: combinedScore,
        blocked: isBlockedModel,
        qualityGates: gates,
        dryRunSummary: `三维几何门禁实测：${modelReport.metrics.meshCount} 个网格、${modelReport.metrics.triangleCount} 个三角面，包络 ${modelReport.metrics.bboxMeters.join(' × ')} m，质量等级 ${modelReport.grade}。`,
        params: previewParams,
        execute: async () => {
          store.parametricConfig = repairedCfg;
          const glb = await exportParametricBuildingGlb(repairedCfg);
          const art = await store.archiveAndDownloadArtifact({
            name: `ai_verified_${visibleFloors}F_${repairedCfg.roofType ?? 'flat'}.glb`,
            artifactKind: 'parametric_glb',
            format: 'GLB',
            mimeType: 'model/gltf-binary',
            reviewScope: 'raw',
            recordCount: modelReport.metrics.meshCount,
            sourceVersionIds: store.active2DVersionId ? [store.active2DVersionId] : [],
            content: glb,
            downloadNow: false,
          });
          turns.value.push({
            id: `A-${Date.now()}`,
            role: 'assistant',
            title: '已通过三维几何质量门禁并归档二进制 GLB',
            body: `已按确定性几何引擎生成 ${visibleFloors} 层三维场景（屋顶：${repairedCfg.roofType}，弧墙/幕墙：${modelReport.metrics.curvedWallCount} 段，总图道路/地块：${modelReport.metrics.roadCount + modelReport.metrics.plotCount} 项，文件大小 ${formatBytes(glb.byteLength)}），归档为成果 ${art?.name ?? ''}，并已同步至 M06 空间建模工作台。`,
            evidence: art ? [art.id, `Quality:${modelReport.grade}(${modelReport.score})`, `SHA256:${art.sha256.slice(0, 12)}`] : [],
            timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            routerBadge: badge,
            qualityScore: combinedScore,
            qualityGates: gates,
          });
          return {
            summary: `质量门禁 ${modelReport.score}分(${modelReport.grade}) 通过，归档参数化 GLB (${formatBytes(glb.byteLength)})`,
            evidenceIds: art ? [art.id] : [],
          };
        },
      };
      return;
    }

    // 3. Read-only Version Comparison
    if (plan.toolName === 'compare_drawings_readonly') {
      const tol = Number(plan.validatedParams.toleranceMm ?? 20) || 20;
      const task = await store.runVersionDiffAnalysis(tol);
      if (task) {
        await studioApi.appendAudit(store.activeProjectId, {
          actor: 'ai_planner',
          toolName: 'compare_drawings_readonly',
          effect: 'readonly',
          status: 'confirmed_executed',
          resourceVersionId: task.compareVersionId,
          inputParams: {
            baseVersionId: task.baseVersionId,
            compareVersionId: task.compareVersionId,
            toleranceMm: tol,
            routerSource: plan.source,
          },
          outputSummary: `新增 ${task.summary.addedCount}, 修改 ${task.summary.modifiedCount}, 删除 ${task.summary.deletedCount}`,
          evidenceIds: task.diffItems.map((d) => d.handleCompare || d.handleBase || d.id),
        });
        await store.refreshProjectData();
        turns.value.push({
          id: `A-${Date.now()}`,
          role: 'assistant',
          title: '确定性双版本差异分析结果',
          body: `对比完成（容差 ${tol}mm）：新增 ${task.summary.addedCount} 处，修改 ${task.summary.modifiedCount} 处，删除 ${task.summary.deletedCount} 处；另检出 ${task.summary.qualityIssueCount} 项几何质量提示。明细：${task.diffItems.slice(0, 8).map((d) => `${d.label}(${d.changeType})`).join('；')}`,
          evidence: task.diffItems.slice(0, 8).map((d) => `#${d.handleCompare || d.handleBase}`),
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          routerBadge: badge,
          qualityScore: plan.qualityScore,
          qualityGates: plan.qualityGates,
        });
      }
      return;
    }

    // 4. Default: Read-only deterministic drawing statistics
    if (store.active2DVersionId) {
      const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
      const topLayers = drw.layers
        .slice(0, 6)
        .map((l) => `${l.name}(${l.entityCount})`)
        .join(', ');
      const blocks = drw.blockDefinitions.map((b) => `${b.name}×${b.instanceCount}`).join(', ');
      await studioApi.appendAudit(store.activeProjectId, {
        actor: 'ai_planner',
        toolName: 'inspect_drawing_statistics',
        effect: 'readonly',
        status: 'confirmed_executed',
        resourceVersionId: drw.resourceVersionId,
        inputParams: { versionId: drw.resourceVersionId, routerSource: plan.source },
        outputSummary: `${drw.layerCount} 图层, ${drw.entityCount} 图元, ${drw.blockInstanceCount} 图块实例`,
        evidenceIds: [drw.id],
      });
      await store.refreshProjectData();
      turns.value.push({
        id: `A-${Date.now()}`,
        role: 'assistant',
        title: `确定性图纸统计报告：${drw.fileName} (${drw.fileType})`,
        body: `• 坐标与单位：本地工程坐标 (${drw.coordinateSystem.unit}，${drw.coordinateSystem.calibrated ? '已标定' : '待校准'})\n• 图层总数：${drw.layerCount} 个（主要图层：${topLayers}）\n• 模型空间图元：${drw.entityCount} 个（文字 ${drw.textCount}，尺寸标注 ${drw.dimensionCount}）\n• 图块实例：${drw.blockInstanceCount} 个（${blocks || '无'}）`,
        evidence: [`Version:${drw.resourceVersionId}`, `Format:${drw.fileType}`, `CAD:${drw.cadVersion}`],
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        routerBadge: badge,
        qualityScore: plan.qualityScore,
        qualityGates: plan.qualityGates,
      });
    }
  } catch (err) {
    turns.value.push({
      id: `ERR-${Date.now()}`,
      role: 'assistant',
      title: '质量门禁或模型路由拦截提示',
      body: err instanceof Error ? err.message : String(err),
      evidence: ['已阻断不可靠执行'],
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    });
  } finally {
    planning.value = false;
  }
}

async function confirmPendingExecution() {
  const act = pendingConfirmation.value;
  if (!act || !store.activeProjectId) return;
  pendingConfirmation.value = null;
  const res = await act.execute();
  await studioApi.appendAudit(store.activeProjectId, {
    actor: 'ai_planner',
    toolName: act.toolName,
    effect: act.effect,
    status: 'confirmed_executed',
    resourceVersionId: store.active2DVersionId,
    inputParams: { ...act.params, qualityScore: act.qualityScore },
    outputSummary: res.summary,
    evidenceIds: res.evidenceIds,
  });
  await store.refreshProjectData();
}

async function cancelPendingExecution() {
  const act = pendingConfirmation.value;
  pendingConfirmation.value = null;
  if (act && store.activeProjectId) {
    await studioApi.appendAudit(store.activeProjectId, {
      actor: 'ai_planner',
      toolName: act.toolName,
      effect: act.effect,
      status: 'cancelled',
      resourceVersionId: store.active2DVersionId,
      inputParams: act.params,
      outputSummary: '人工预览沙箱与质量评分后取消执行',
      evidenceIds: [],
    });
    await store.refreshProjectData();
  }
}

async function loadMcpCatalog() {
  try {
    const res = await studioApi.listMcpTools();
    mcpProtocol.value = res.protocol;
    mcpTools.value = res.tools;
    syncMcpDefaultArgs(selectedMcpTool.value);
  } catch {
    // Ignore
  }
}

function syncMcpDefaultArgs(toolName: string) {
  selectedMcpTool.value = toolName;
  if (toolName === 'list_projects') {
    mcpArgsJson.value = '{}';
  } else if (toolName === 'query_persisted_ledger') {
    mcpArgsJson.value = JSON.stringify({ versionId: store.active2DVersionId }, null, 2);
  } else {
    mcpArgsJson.value = JSON.stringify({ projectId: store.activeProjectId }, null, 2);
  }
}

async function invokeMcpEndpoint() {
  if (!store.activeProjectId) return;
  try {
    const args = JSON.parse(mcpArgsJson.value || '{}') as Record<string, unknown>;
    const resp = await studioApi.callMcpTool(store.activeProjectId, selectedMcpTool.value, args);
    mcpOutputJson.value = JSON.stringify(resp, null, 2);
    await store.refreshProjectData();
    store.showToast(`MCP 调用成功: ${resp.summary}`);
  } catch (err) {
    mcpOutputJson.value = `调用错误: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function runDeterministicSkillPipeline() {
  if (!store.active2DVersionId || !store.activeProjectId) return;
  skillStepsLog.value = [];
  const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
  skillStepsLog.value.push({
    step: '1. 读取不可变图纸 (DXF / 矢量PDF) 与单位校验',
    status: '完成',
    detail: `${drw.fileName} (${drw.layerCount} 图层, ${drw.entityCount} 图元, 单位 ${drw.coordinateSystem.unit})`,
  });
  const devs = await store.runRuleExtraction('device');
  skillStepsLog.value.push({
    step: '2. 确定性提取设备点位与邻近编号关联',
    status: '完成',
    detail: `提取 ${devs.length} 条设备候选记录并关联 SourceReference 句柄`,
  });
  const spaces = await store.runRuleExtraction('space');
  skillStepsLog.value.push({
    step: '3. 闭合空间面积测算与未闭合轮廓排查',
    status: '完成',
    detail: `识别 ${spaces.length} 个空间区域（其中 ${spaces.filter((s) => s.issues.length > 0).length} 处未闭合告警）`,
  });
  const pCfg = extractParametricConfigFromDrawing(drw, store.activeCorrections2D);
  const qReport = evaluateParametricModelQuality(pCfg);
  skillStepsLog.value.push({
    step: '4. 参数化三维空间建模预检与几何质量评分',
    status: `${qReport.score}分 (${qReport.grade})`,
    detail: `可生成 ${qReport.metrics.meshCount} 个构件网格 / ${qReport.metrics.triangleCount} 三角面，外墙闭合率 ${(qReport.metrics.perimeterClosedRatio * 100).toFixed(0)}%`,
  });
  await studioApi.appendAudit(store.activeProjectId, {
    actor: 'workflow',
    toolName: 'skill_drawing_full_inspection',
    effect: 'write_derived',
    status: 'confirmed_executed',
    resourceVersionId: store.active2DVersionId,
    inputParams: { fileName: drw.fileName },
    outputSummary: `流水线完成：设备 ${devs.length} 条，空间 ${spaces.length} 个，三维质检 ${qReport.score}分`,
    evidenceIds: [drw.id],
  });
  await store.refreshProjectData();
}

onMounted(() => {
  void loadMcpCatalog();
  void loadAiRouterConfig();
});
</script>

<template>
  <div class="workbench-grid">
    <!-- Left Navigation -->
    <aside class="pane-left">
      <div class="pane-title"><span>M08 AI 与开放工具</span></div>
      <div class="pane-scroll" style="padding: 9px">
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 35px"
          :class="{ active: subMode === 'assistant' }"
          @click="subMode = 'assistant'"
        >
          <SvgIcon name="ai" /><span>AI 工程意图规划器</span>
        </button>
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 35px"
          :class="{ active: subMode === 'gateway' }"
          data-testid="m08-nav-gateway"
          @click="subMode = 'gateway'"
        >
          <SvgIcon name="settings" /><span>模型网关与质量门禁</span>
        </button>
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 35px"
          :class="{ active: subMode === 'mcp' }"
          data-testid="m08-nav-mcp"
          @click="subMode = 'mcp'"
        >
          <SvgIcon name="rule" /><span>MCP 协议服务调试</span>
        </button>
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 35px"
          :class="{ active: subMode === 'skills' }"
          @click="subMode = 'skills'"
        >
          <SvgIcon name="scan" /><span>确定性 Skill 编排</span>
        </button>
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 35px"
          :class="{ active: subMode === 'audits' }"
          data-testid="m08-nav-audits"
          @click="subMode = 'audits'"
        >
          <SvgIcon name="table" /><span>执行审计记录 ({{ store.audits.length }})</span>
        </button>

        <div class="info-callout" style="margin-top: 14px">
          <b>如何确保模型生成质量可控：</b><br />
          1. <b>真实图纸锚定</b>：自动向模型注入当前图纸真实图层/图块表，杜绝盲猜图层名。<br />
          2. <b>五重质量门禁</b>：Schema 契约 → 图层核验 → 毫米/米量纲纠偏 → 三维闭合与零NaN质检 → 沙箱试算确认。<br />
          3. <b>自动兜底</b>：外网波动或模型异常时零中断回退确定性引擎。
        </div>
      </div>
    </aside>

    <!-- Center Stage -->
    <main class="page-main">
      <!-- 1. Assistant -->
      <template v-if="subMode === 'assistant'">
        <div class="card">
          <div class="card-head">
            <span>AI 图纸与三维资产质量受控规划器</span>
            <div style="display: flex; gap: 6px; align-items: center">
              <span class="pill ok">{{ activeContextSummary.aiModeLabel }}</span>
              <button type="button" class="btn" style="height: 24px; font-size: 11px" @click="subMode = 'gateway'">
                配置内/外网模型
              </button>
            </div>
          </div>
          <div class="card-body">
            <div style="max-height: 330px; overflow: auto; display: grid; gap: 10px; margin-bottom: 12px">
              <div
                v-for="t in turns"
                :key="t.id"
                :style="{
                  padding: '10px 12px',
                  borderRadius: '4px',
                  borderLeft: t.role === 'user' ? '3px solid #2267b3' : '3px solid #1f7c63',
                  background: t.role === 'user' ? '#eaf2fc' : '#f3f7fb',
                }"
              >
                <div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: #61768b; margin-bottom: 4px">
                  <span><b>{{ t.title }}</b> · {{ t.timestamp }}</span>
                  <span v-if="t.routerBadge" class="pill ok" style="font-size: 10px">
                    {{ t.routerBadge }}<template v-if="t.qualityScore !== undefined"> · 质量 {{ t.qualityScore }}/100</template>
                  </span>
                </div>
                <div style="white-space: pre-line; font-size: 12.5px; line-height: 1.65">{{ t.body }}</div>
                <div v-if="t.qualityGates && t.qualityGates.length > 0" style="margin-top: 7px; display: grid; gap: 3px">
                  <div
                    v-for="g in t.qualityGates"
                    :key="g.gate + g.label"
                    style="font-size: 11px; color: #465c72; background: #e8eff6; padding: 3px 7px; border-radius: 3px"
                  >
                    <b>[{{ g.status === 'pass' ? '通过' : g.status === 'auto_fixed' ? '自动纠偏' : g.status === 'fail' ? '阻断' : '提示' }}] {{ g.label }}：</b>{{ g.detail }}
                  </div>
                </div>
                <div v-if="t.evidence.length > 0" style="margin-top: 6px; display: flex; flex-wrap: wrap; gap: 4px">
                  <span v-for="ev in t.evidence" :key="ev" class="pill">{{ ev }}</span>
                </div>
              </div>
            </div>

            <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px">
              <button
                v-for="qp in quickPrompts"
                :key="qp"
                type="button"
                class="btn"
                style="font-size: 11px"
                :disabled="planning"
                @click="handleSendPrompt(qp)"
              >
                {{ qp }}
              </button>
            </div>

            <div style="display: flex; gap: 8px">
              <input
                v-model="chatInput"
                data-testid="input-ai-prompt"
                class="input-sm"
                style="height: 34px"
                placeholder="输入图纸查询、台账提取、版本对比或复杂斜屋顶/弧形幕墙/总图道路三维建模指令..."
                @keyup.enter="handleSendPrompt()"
              />
              <button
                type="button"
                class="btn primary"
                data-testid="btn-send-ai-prompt"
                style="height: 34px; padding: 0 16px"
                :disabled="planning"
                @click="handleSendPrompt()"
              >
                {{ planning ? '门禁校验中...' : '规划并执行' }}
              </button>
            </div>
          </div>
        </div>
      </template>

      <!-- 2. Intranet / External OpenAI-Compatible Gateway & Quality Gate Strategy -->
      <template v-else-if="subMode === 'gateway'">
        <div class="card">
          <div class="card-head">
            <span>内网私有化 / 外网公有云 OpenAI 兼容模型网关与五重质量门禁配置</span>
            <span class="pill ok">API Key 服务端脱敏存储</span>
          </div>
          <div class="card-body" style="display: grid; gap: 13px; max-width: 780px">
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px">
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">1. 意图路由与降级策略</label>
                <select v-model="aiConfig.mode" data-testid="select-ai-mode" class="input-sm" style="height: 33px">
                  <option value="hybrid_auto">混合质量门禁路由（推荐：优先 LLM，异常自动降级确定性引擎）</option>
                  <option value="deterministic_only">纯本地离线确定性路由（100% 零网络外呼）</option>
                  <option value="llm_strict">严格大模型路由（仅使用配置 LLM，未过门禁直接拦截）</option>
                </select>
              </div>
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">2. 网络安全出境边界</label>
                <select v-model="aiConfig.networkScope" data-testid="select-ai-scope" class="input-sm" style="height: 33px">
                  <option value="intranet">仅限内网私有化端点（硬件级拦截公网域名与元数据 SSRF）</option>
                  <option value="external">允许外网公有云大模型 API（由后端安全代理，前端不裸露密钥）</option>
                </select>
              </div>
            </div>

            <div>
              <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">3. 快速填入主流内网 / 外网 OpenAI 兼容服务预设</label>
              <div style="display: flex; flex-wrap: wrap; gap: 6px">
                <button type="button" class="btn" @click="applyProviderPreset('ollama_local')">内网 Ollama (本地)</button>
                <button type="button" class="btn" @click="applyProviderPreset('vllm_intranet')">内网 vLLM / LocalAI</button>
                <button type="button" class="btn" @click="applyProviderPreset('deepseek')">外网 DeepSeek API</button>
                <button type="button" class="btn" @click="applyProviderPreset('qwen_dashscope')">外网 通义千问 DashScope</button>
                <button type="button" class="btn" @click="applyProviderPreset('openai')">外网 OpenAI API</button>
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1.4fr 1fr; gap: 12px">
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">OpenAI 兼容接口 Base URL</label>
                <input
                  v-model="aiConfig.baseUrl"
                  data-testid="input-ai-baseurl"
                  class="input-sm"
                  placeholder="如 http://127.0.0.1:11434/v1 或 https://api.deepseek.com/v1"
                />
              </div>
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">模型标识 (Model ID)</label>
                <input
                  v-model="aiConfig.model"
                  data-testid="input-ai-model"
                  class="input-sm"
                  placeholder="如 qwen2.5-coder:14b / deepseek-chat / gpt-4o-mini"
                />
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1.4fr 0.6fr 0.6fr; gap: 12px">
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">
                  API Key 密钥
                  <span v-if="aiConfig.hasApiKey" style="color: #1d7a60">（已加密保存：{{ aiConfig.apiKeyMasked }}）</span>
                </label>
                <input
                  v-model="apiKeyDraft"
                  type="password"
                  class="input-sm"
                  :placeholder="aiConfig.hasApiKey ? '留空保持现有密钥，输入新值覆盖' : '内网免密可留空；外网填写 sk-...'"
                />
              </div>
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">采样温度 (0~0.5)</label>
                <input v-model.number="aiConfig.temperature" type="number" step="0.05" min="0" max="0.5" class="input-sm" />
              </div>
              <div>
                <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 4px">最低放行质量分</label>
                <input v-model.number="aiConfig.minQualityScore" type="number" step="5" min="60" max="95" class="input-sm" />
              </div>
            </div>

            <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center">
              <button
                type="button"
                class="btn primary"
                data-testid="btn-save-ai-config"
                :disabled="savingConfig"
                @click="saveAiRouterConfig(false)"
              >
                保存网关与质量门禁策略
              </button>
              <button
                type="button"
                class="btn"
                data-testid="btn-probe-ai"
                :disabled="probing || !aiConfig.baseUrl"
                @click="runConnectionProbe"
              >
                {{ probing ? '正在探测模型契约...' : '实测接口连通性与结构化 JSON 输出' }}
              </button>
              <button
                v-if="aiConfig.hasApiKey"
                type="button"
                class="btn"
                @click="saveAiRouterConfig(true)"
              >
                清除已存密钥
              </button>
            </div>

            <div v-if="probeResult" class="info-callout" :style="{ borderColor: probeResult.reachable ? '#1f7c63' : '#c95c3c' }">
              <b>探测结果：{{ probeResult.reachable ? '接口连通成功' : '连通受阻或策略拦截' }}</b>
              （网络域：<code>{{ probeResult.networkScope }}</code> · 耗时：{{ probeResult.latencyMs }}ms · 结构化 JSON 契约：{{ probeResult.structuredJsonOk ? '合规' : '未就绪' }}）
              <div style="margin-top: 4px">{{ probeResult.message }}</div>
            </div>
          </div>
        </div>
      </template>

      <!-- 3. MCP Debugger -->
      <template v-else-if="subMode === 'mcp'">
        <div class="card">
          <div class="card-head">
            <span>MCP HTTP+JSON 只读确定性工具服务 ({{ mcpProtocol }})</span>
            <span class="pill ok">端点 /api/v1/mcp/call 已就绪</span>
          </div>
          <div class="card-body" style="display: grid; grid-template-columns: 240px 1fr; gap: 14px">
            <div style="display: grid; gap: 6px; align-content: start">
              <button
                v-for="tool in mcpTools"
                :key="tool.name"
                type="button"
                class="btn"
                style="height: auto; padding: 9px 10px; justify-content: flex-start; text-align: left"
                :class="{ primary: selectedMcpTool === tool.name }"
                @click="syncMcpDefaultArgs(tool.name)"
              >
                <div>
                  <div><code>{{ tool.name }}</code></div>
                  <div style="font-size: 10.5px; opacity: 0.85; white-space: normal; margin-top: 2px">
                    {{ tool.description }}
                  </div>
                </div>
              </button>
            </div>

            <div>
              <label style="display: block; font-size: 12px; color: #5b6f84; margin-bottom: 5px">
                输入参数 JSON (<code>arguments</code>)
              </label>
              <textarea
                v-model="mcpArgsJson"
                class="input-sm"
                style="height: 92px; padding: 8px; font-family: ui-monospace, monospace"
              ></textarea>
              <div style="margin: 10px 0">
                <button
                  type="button"
                  class="btn primary"
                  data-testid="btn-call-mcp"
                  @click="invokeMcpEndpoint"
                >
                  发送真实 MCP 请求 (/api/v1/mcp/call)
                </button>
              </div>
              <div v-if="mcpOutputJson" class="code-block" data-testid="mcp-response-box">{{ mcpOutputJson }}</div>
            </div>
          </div>
        </div>
      </template>

      <!-- 4. Skill Pipeline -->
      <template v-else-if="subMode === 'skills'">
        <div class="card">
          <div class="card-head">
            <span>确定性图纸解析与三维质量联合审查 Skill</span>
            <button type="button" class="btn primary" @click="runDeterministicSkillPipeline">
              一键运行全图设备+闭合空间+三维建模质检流水线
            </button>
          </div>
          <div class="card-body">
            <div class="info-callout" style="margin-bottom: 12px">
              流水线步骤：<code>读取 DXF/矢量PDF 并校验单位</code> → <code>设备图块与邻近编号关联</code> →
              <code>空间多段线面积与未闭合检查</code> → <code>三维参数化生成质量评分与 SQLite 审计</code>
            </div>
            <div v-for="st in skillStepsLog" :key="st.step" class="card" style="margin-bottom: 8px">
              <div class="card-body" style="padding: 10px 13px; display: flex; justify-content: space-between">
                <div>
                  <b>{{ st.step }}</b>
                  <div style="font-size: 11.5px; color: #5d7288; margin-top: 3px">{{ st.detail }}</div>
                </div>
                <span class="pill ok">{{ st.status }}</span>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- 5. Audits -->
      <template v-else-if="subMode === 'audits'">
        <div class="card">
          <div class="card-head">
            <span>AI 规划、质量门禁与 MCP 工具执行审计表 ({{ store.audits.length }})</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>发起主体</th>
                <th>确定性工具名称</th>
                <th>操作级别</th>
                <th>执行状态</th>
                <th>输出摘要</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.audits.length === 0">
                <td colspan="6" style="text-align: center; padding: 20px; color: #788b9f">
                  尚无审计记录。在上方运行 AI 规划或 MCP 工具调用后将实时记录。
                </td>
              </tr>
              <tr v-for="aud in store.audits" :key="aud.id">
                <td><code>{{ aud.actor }}</code></td>
                <td><b>{{ aud.toolName }}</b></td>
                <td>{{ aud.effect }}</td>
                <td>
                  <span class="pill" :class="aud.status === 'confirmed_executed' ? 'ok' : 'warn'">
                    {{ aud.status }}
                  </span>
                </td>
                <td>{{ aud.outputSummary }}</td>
                <td>{{ formatShortTime(aud.createdAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </main>

    <!-- Right Context Inspector -->
    <aside class="pane-right">
      <div class="pane-title"><span>当前锚定上下文与质量状态</span></div>
      <div class="pane-scroll">
        <div class="inspector-section">
          <div class="kv-row"><span class="kv-key">激活工程</span><span class="kv-val"><b>{{ activeContextSummary.project }}</b></span></div>
          <div class="kv-row"><span class="kv-key">二维图纸</span><span class="kv-val">[{{ activeContextSummary.active2DFormat }}] {{ activeContextSummary.active2D }}</span></div>
          <div class="kv-row"><span class="kv-key">三维模型</span><span class="kv-val">{{ activeContextSummary.active3D }}</span></div>
          <div class="kv-row"><span class="kv-key">路由模式</span><span class="kv-val">{{ activeContextSummary.aiModeLabel }}</span></div>
          <div class="kv-row"><span class="kv-key">已提取台账</span><span class="kv-val">{{ activeContextSummary.persistedBusinessObjects }} 条</span></div>
          <div class="kv-row"><span class="kv-key">归档成果</span><span class="kv-val">{{ activeContextSummary.artifactsCount }} 份</span></div>
        </div>
      </div>
    </aside>

    <!-- Mandatory Human Confirmation Modal with Quality Gate Scorecard & Dry-Run Preview -->
    <div v-if="pendingConfirmation" class="modal-backdrop">
      <div class="modal-box" style="width: 640px" role="dialog" aria-label="确定性工具调用人工确认">
        <div class="modal-head">
          <span>五重质量门禁预检与人工执行确认</span>
          <div style="display: flex; gap: 6px">
            <span class="pill" :class="pendingConfirmation.blocked ? 'warn' : 'ok'">
              质量评分 {{ pendingConfirmation.qualityScore }}/100{{ pendingConfirmation.blocked ? ' (已阻断)' : '' }}
            </span>
            <span class="pill warn">{{ pendingConfirmation.effect }}</span>
          </div>
        </div>
        <div class="modal-body">
          <p style="margin: 0 0 6px; font-size: 12.5px">
            路由来源：<code>{{ pendingConfirmation.routerSourceLabel }}</code><br />
            即将调用确定性工具 <code>{{ pendingConfirmation.toolName }}</code>：<b>{{ pendingConfirmation.title }}</b>
          </p>

          <div style="display: grid; gap: 4px; margin-bottom: 9px">
            <div
              v-for="g in pendingConfirmation.qualityGates"
              :key="g.gate + g.label"
              :style="{
                fontSize: '11.5px',
                background: g.status === 'fail' ? '#fdf0ee' : '#edf3f9',
                borderLeft: g.status === 'fail' ? '3px solid #c94a38' : '3px solid #1f7c63',
                padding: '5px 8px',
                borderRadius: '3px',
              }"
            >
              <b>[{{ g.status === 'pass' ? '通过' : g.status === 'auto_fixed' ? '已自动纠偏' : g.status === 'fail' ? '门禁阻断' : '提示' }}] {{ g.label }}</b>：{{ g.detail }}
            </div>
          </div>

          <div class="code-block" style="max-height: 170px; overflow: auto">{{ JSON.stringify(pendingConfirmation.params, null, 2) }}</div>
          <div class="info-callout" style="margin-top: 9px">
            {{ pendingConfirmation.dryRunSummary }} 原始入库工程图纸保持只读不可变。
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" @click="cancelPendingExecution">取消并记入审计</button>
          <button
            type="button"
            class="btn primary"
            data-testid="btn-confirm-ai-tool"
            :disabled="pendingConfirmation.blocked"
            @click="confirmPendingExecution"
          >
            {{ pendingConfirmation.blocked ? '未通过三维质量门禁（已阻断）' : '确认参数并执行' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
