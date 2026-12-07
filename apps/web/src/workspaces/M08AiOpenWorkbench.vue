<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { exportParametricBuildingGlb } from '@cad-studio/geometry';
import { studioApi, type McpToolSpec } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { formatBytes, formatShortTime } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const subMode = ref<'assistant' | 'tools' | 'skills' | 'mcp' | 'audits'>('assistant');

interface AssistantTurn {
  id: string;
  role: 'user' | 'assistant';
  title: string;
  body: string;
  evidence: string[];
  timestamp: string;
}

interface PendingConfirmAction {
  toolName: string;
  title: string;
  effect: 'write_derived' | 'export_file';
  params: Record<string, unknown>;
  execute: () => Promise<{ summary: string; evidenceIds: string[] }>;
}

const chatInput = ref('');
const turns = ref<AssistantTurn[]>([
  {
    id: 'WELCOME',
    role: 'assistant',
    title: '确定性工程图纸 AI 规划器（严格禁止凭空编造数据）',
    body: '所有几何统计、设备提取、版本对比与三维构建均调用底层确定性引擎完成；涉及写入派生台账或导出成果的操作均会弹出参数预览，经您确认后执行并记入 SQLite 审计表。',
    evidence: ['AI 与确定性计算分离策略已启用'],
    timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
  },
]);

const pendingConfirmation = ref<PendingConfirmAction | null>(null);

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
  '按安防模板提取当前图纸监控摄像机台账（需参数预览与人工确认）',
  '对比一层安防平面图 V1 与 V2 的差异与几何质量问题',
  '基于当前墙体轮廓生成参数化三维建筑 GLB 成果（需人工确认）',
];

const activeContextSummary = computed(() => ({
  project: store.activeProject?.name ?? '未选择',
  active2D: store.active2DEntry?.version.fileName ?? '无',
  active3D: store.active3DEntry?.version.fileName ?? '无',
  persistedBusinessObjects: store.businessObjects.length,
  artifactsCount: store.artifacts.length,
}));

async function handleSendPrompt(preset?: string) {
  const prompt = (preset ?? chatInput.value).trim();
  if (!prompt) return;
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

  // Deterministic intent routing -> zero hallucinated engineering figures!
  if (/提取|摄像机|安防|台账/.test(prompt)) {
    const params = {
      resourceVersionId: store.active2DVersionId,
      fileName: store.active2DEntry?.version.fileName,
      templateId: store.activeTemplateId,
      category: 'device',
      layerPattern: 'E-CCTV,E-FIRE,E-ACS',
      labelRadiusM: 2.0,
    };
    pendingConfirmation.value = {
      toolName: 'run_deterministic_device_extraction',
      title: '执行确定性设备点位提取并写入派生业务对象表',
      effect: 'write_derived',
      params,
      execute: async () => {
        const list = await store.runRuleExtraction('device', {
          layerPattern: 'E-CCTV,E-FIRE,E-ACS',
          labelRadiusM: 2.0,
        });
        const handles = list.flatMap((o) => o.sources.map((s) => `#${s.rawHandle}`)).slice(0, 10);
        turns.value.push({
          id: `A-${Date.now()}`,
          role: 'assistant',
          title: '已确认执行：确定性设备点位提取完成',
          body: `从图纸 ${store.active2DEntry?.version.fileName} 中确定性提取 ${list.length} 台设备点位（含邻近文字编号关联），已写入待人工校核台账。`,
          evidence: handles,
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        });
        return {
          summary: `提取并持久化 ${list.length} 条设备候选记录`,
          evidenceIds: handles,
        };
      },
    };
    return;
  }

  if (/GLB|三维|空间建模|参数化/.test(prompt)) {
    const cfg = store.parametricConfig;
    const params = {
      sourceFileName: cfg.sourceFileName,
      floorCount: cfg.floors.filter((f) => f.visible).length,
      wallSegmentCount: cfg.walls.length,
      facadeStyle: cfg.facadeStyle,
      outputFormat: 'GLB (binary glTF 2.0)',
    };
    pendingConfirmation.value = {
      toolName: 'export_parametric_building_glb',
      title: '生成多楼层参数化建筑二进制 GLB 并归档至成果库',
      effect: 'export_file',
      params,
      execute: async () => {
        const glb = await exportParametricBuildingGlb(cfg);
        const art = await store.archiveAndDownloadArtifact({
          name: `ai_planned_building_${params.floorCount}F.glb`,
          artifactKind: 'parametric_glb',
          format: 'GLB',
          mimeType: 'model/gltf-binary',
          reviewScope: 'raw',
          recordCount: cfg.walls.length,
          sourceVersionIds: store.active2DVersionId ? [store.active2DVersionId] : [],
          content: glb,
          downloadNow: false,
        });
        turns.value.push({
          id: `A-${Date.now()}`,
          role: 'assistant',
          title: '已确认执行：参数化二进制 GLB 已生成归档',
          body: `已按确定性几何算法生成 ${params.floorCount} 层三维模型 (${formatBytes(glb.byteLength)}) 并归档为成果 ${art?.name ?? ''}。可在 M01 成果管理下载。`,
          evidence: art ? [art.id, art.sha256.slice(0, 16)] : [],
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        });
        return {
          summary: `生成并归档参数化 GLB (${formatBytes(glb.byteLength)})`,
          evidenceIds: art ? [art.id] : [],
        };
      },
    };
    return;
  }

  if (/对比|差异|V1|V2/i.test(prompt)) {
    const task = await store.runVersionDiffAnalysis(20);
    if (task) {
      if (store.activeProjectId) {
        await studioApi.appendAudit(store.activeProjectId, {
          actor: 'ai_planner',
          toolName: 'compare_drawings_readonly',
          effect: 'readonly',
          status: 'confirmed_executed',
          resourceVersionId: task.compareVersionId,
          inputParams: { baseVersionId: task.baseVersionId, compareVersionId: task.compareVersionId, toleranceMm: 20 },
          outputSummary: `新增 ${task.summary.addedCount}, 修改 ${task.summary.modifiedCount}, 删除 ${task.summary.deletedCount}`,
          evidenceIds: task.diffItems.map((d) => d.handleCompare || d.handleBase || d.id),
        });
        await store.refreshProjectData();
      }
      turns.value.push({
        id: `A-${Date.now()}`,
        role: 'assistant',
        title: '确定性双版本差异分析结果',
        body: `对比完成：新增 ${task.summary.addedCount} 处，修改 ${task.summary.modifiedCount} 处，删除 ${task.summary.deletedCount} 处；另检出 ${task.summary.qualityIssueCount} 项几何质量提示。明细：${task.diffItems.map((d) => `${d.label}(${d.changeType})`).join('；')}`,
        evidence: task.diffItems.map((d) => `#${d.handleCompare || d.handleBase}`),
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      });
    }
    return;
  }

  // Default: Read-only deterministic drawing & model inspection
  if (store.active2DVersionId) {
    const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
    const topLayers = drw.layers
      .slice(0, 6)
      .map((l) => `${l.name}(${l.entityCount})`)
      .join(', ');
    const blocks = drw.blockDefinitions.map((b) => `${b.name}×${b.instanceCount}`).join(', ');
    if (store.activeProjectId) {
      await studioApi.appendAudit(store.activeProjectId, {
        actor: 'ai_planner',
        toolName: 'inspect_drawing_statistics',
        effect: 'readonly',
        status: 'confirmed_executed',
        resourceVersionId: drw.resourceVersionId,
        inputParams: { versionId: drw.resourceVersionId },
        outputSummary: `${drw.layerCount} 图层, ${drw.entityCount} 图元, ${drw.blockInstanceCount} 图块实例`,
        evidenceIds: [drw.id],
      });
      await store.refreshProjectData();
    }
    turns.value.push({
      id: `A-${Date.now()}`,
      role: 'assistant',
      title: `确定性图纸统计报告：${drw.fileName}`,
      body: `• 坐标与单位：本地工程坐标 (${drw.coordinateSystem.unit}，${drw.coordinateSystem.calibrated ? '已标定' : '待校准'})\n• 图层总数：${drw.layerCount} 个（主要图层：${topLayers}）\n• 模型空间图元：${drw.entityCount} 个（文字 ${drw.textCount}，尺寸标注 ${drw.dimensionCount}）\n• 图块实例：${drw.blockInstanceCount} 个（${blocks || '无'}）`,
      evidence: [`Version:${drw.resourceVersionId}`, `CAD:${drw.cadVersion}`],
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    });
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
    inputParams: act.params,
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
      outputSummary: '人工预览参数后取消执行',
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
    step: '1. 读取不可变 DXF 图纸与单位校验',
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
  await studioApi.appendAudit(store.activeProjectId, {
    actor: 'workflow',
    toolName: 'skill_drawing_full_inspection',
    effect: 'write_derived',
    status: 'confirmed_executed',
    resourceVersionId: store.active2DVersionId,
    inputParams: { fileName: drw.fileName },
    outputSummary: `流水线完成：设备 ${devs.length} 条，空间 ${spaces.length} 个`,
    evidenceIds: [drw.id],
  });
  await store.refreshProjectData();
}

onMounted(() => {
  void loadMcpCatalog();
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
          <b>架构铁律：AI 与确定性分离</b><br />
          1. AI 仅负责意图路由与参数构造，绝不心算或捏造坐标、面积、数量。<br />
          2. 写派生数据或导出文件前强制弹出参数预览确认框。<br />
          3. 每次执行均落库 SQLite <code>audits</code> 审计日志。
        </div>
      </div>
    </aside>

    <!-- Center Stage -->
    <main class="page-main">
      <!-- 1. Assistant -->
      <template v-if="subMode === 'assistant'">
        <div class="card">
          <div class="card-head">
            <span>AI 图纸与模型确定性助手</span>
            <span class="pill ok">证据溯源开启</span>
          </div>
          <div class="card-body">
            <div style="max-height: 310px; overflow: auto; display: grid; gap: 10px; margin-bottom: 12px">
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
                <div style="font-size: 11px; color: #61768b; margin-bottom: 4px">
                  <b>{{ t.title }}</b> · {{ t.timestamp }}
                </div>
                <div style="white-space: pre-line; font-size: 12.5px; line-height: 1.65">{{ t.body }}</div>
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
                placeholder="输入图纸查询、台账提取、版本对比或参数化建模指令..."
                @keyup.enter="handleSendPrompt()"
              />
              <button
                type="button"
                class="btn primary"
                data-testid="btn-send-ai-prompt"
                style="height: 34px; padding: 0 16px"
                @click="handleSendPrompt()"
              >
                规划并执行
              </button>
            </div>
          </div>
        </div>
      </template>

      <!-- 2. MCP Debugger -->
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

      <!-- 3. Skill Pipeline -->
      <template v-else-if="subMode === 'skills'">
        <div class="card">
          <div class="card-head">
            <span>确定性图纸解析与空间审查自动化 Skill</span>
            <button type="button" class="btn primary" @click="runDeterministicSkillPipeline">
              一键运行全图设备+闭合空间联合审查流水线
            </button>
          </div>
          <div class="card-body">
            <div class="info-callout" style="margin-bottom: 12px">
              流水线步骤：<code>读取 DXF 并校验 $INSUNITS</code> → <code>设备图块与邻近文字编号关联</code> →
              <code>空间多段线面积测算与未闭合检查</code> → <code>写入 SQLite 台账与审计表</code>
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

      <!-- 4. Audits -->
      <template v-else-if="subMode === 'audits'">
        <div class="card">
          <div class="card-head">
            <span>AI 规划与 MCP 工具执行审计表 ({{ store.audits.length }})</span>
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
      <div class="pane-title"><span>当前绑定工程上下文</span></div>
      <div class="pane-scroll">
        <div class="inspector-section">
          <div class="kv-row"><span class="kv-key">激活工程</span><span class="kv-val"><b>{{ activeContextSummary.project }}</b></span></div>
          <div class="kv-row"><span class="kv-key">二维图纸</span><span class="kv-val">{{ activeContextSummary.active2D }}</span></div>
          <div class="kv-row"><span class="kv-key">三维模型</span><span class="kv-val">{{ activeContextSummary.active3D }}</span></div>
          <div class="kv-row"><span class="kv-key">已提取台账</span><span class="kv-val">{{ activeContextSummary.persistedBusinessObjects }} 条</span></div>
          <div class="kv-row"><span class="kv-key">归档成果</span><span class="kv-val">{{ activeContextSummary.artifactsCount }} 份</span></div>
        </div>
      </div>
    </aside>

    <!-- Mandatory Human Confirmation Modal for Write / Export Actions -->
    <div v-if="pendingConfirmation" class="modal-backdrop">
      <div class="modal-box" role="dialog" aria-label="确定性工具调用人工确认">
        <div class="modal-head">
          <span>参数预览与人工执行确认</span>
          <span class="pill warn">{{ pendingConfirmation.effect }}</span>
        </div>
        <div class="modal-body">
          <p style="margin: 0 0 8px">
            即将调用确定性程序工具 <code>{{ pendingConfirmation.toolName }}</code>：
            <b>{{ pendingConfirmation.title }}</b>
          </p>
          <div class="code-block">{{ JSON.stringify(pendingConfirmation.params, null, 2) }}</div>
          <div class="info-callout" style="margin-top: 10px">
            确认后将由确定性几何/规则程序执行计算并记入审计日志，原始入库工程图纸保持不可变。
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" @click="cancelPendingExecution">取消并记入审计</button>
          <button
            type="button"
            class="btn primary"
            data-testid="btn-confirm-ai-tool"
            @click="confirmPendingExecution"
          >
            确认参数并执行
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
