<script setup lang="ts">
import { computed, ref } from 'vue';
import type { WorkspaceId } from '@cad-studio/contracts';
import { useStudioStore } from '../stores/studio';
import SvgIcon from './SvgIcon.vue';

const store = useStudioStore();

const emit = defineEmits<{
  (e: 'cadAction', action: string): void;
  (e: 'modelAction', action: string): void;
}>();

const workspaceTabs: Array<{ id: WorkspaceId; label: string; sepRight?: boolean; pushRight?: boolean }> = [
  { id: 'manage', label: '工程中心', sepRight: true },
  { id: 'view', label: '图纸查看' },
  { id: '3d', label: '三维查看' },
  { id: 'industry', label: '图纸解析' },
  { id: 'compare', label: '图纸分析' },
  { id: 'build', label: '空间建模' },
  { id: 'convert', label: '格式转换' },
  { id: 'aiwork', label: 'AI 与开放工具', pushRight: true },
];

const quickFileInput = ref<HTMLInputElement | null>(null);
const uploadFileObj = ref<File | null>(null);
const uploadDisplayName = ref('');
const uploadVersionLabel = ref('');
const uploadPdfScale = ref<number>(100);
const commandQuery = ref('');

const isPickedPdf = computed(() => Boolean(uploadFileObj.value && /\.pdf$/i.test(uploadFileObj.value.name)));

function openQuickUpload(targetResourceId = '') {
  store.uploadTargetResourceId = targetResourceId;
  uploadFileObj.value = null;
  uploadDisplayName.value = '';
  uploadVersionLabel.value = '';
  uploadPdfScale.value = 100;
  store.uploadModalOpen = true;
}

function onModalFilePicked(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0] ?? null;
  uploadFileObj.value = f;
  if (f && !uploadDisplayName.value && !store.uploadTargetResourceId) {
    uploadDisplayName.value = f.name.replace(/\.[^.]+$/, '');
  }
}

async function submitUploadModal() {
  if (!uploadFileObj.value) {
    store.showToast('请选择要入库的工程图纸或三维模型文件');
    return;
  }
  const ok = await store.uploadEngineeringFile(uploadFileObj.value, {
    resourceId: store.uploadTargetResourceId || undefined,
    name: uploadDisplayName.value.trim() || undefined,
    versionLabel: uploadVersionLabel.value.trim() || undefined,
    pdfScale: isPickedPdf.value ? uploadPdfScale.value : undefined,
    autoOpen: true,
  });
  if (ok) {
    store.uploadModalOpen = false;
  }
}

async function onDirectQuickFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) {
    await store.uploadEngineeringFile(f, { autoOpen: true });
  }
  input.value = '';
}

const commandItems = computed(() => {
  const items: Array<{ id: string; title: string; subtitle: string; run: () => void }> = [
    {
      id: 'ws-manage',
      title: '切换至 M01 工程中心',
      subtitle: '管理工程、不可变文件版本、成果归档、备份恢复与运行监测',
      run: () => (store.activeWorkspace = 'manage'),
    },
    {
      id: 'ws-view',
      title: '切换至 M02 二维 CAD 工作台',
      subtitle: '真实 WebGL 图纸查看、图层控制、捕捉测量、文字/图块提取与轻量修正',
      run: () => (store.activeWorkspace = 'view'),
    },
    {
      id: 'ws-3d',
      title: '切换至 M03 三维模型工作台',
      subtitle: '查看 IFC / STEP / GLB / OBJ / STL 模型、BIM 属性树、剖切与爆炸视图',
      run: () => (store.activeWorkspace = '3d'),
    },
    {
      id: 'ws-industry',
      title: '切换至 M04 图纸解析工作台',
      subtitle: '行业模板规则提取设备台账、编号关联、空间面积、管线拓扑与人工校核',
      run: () => (store.activeWorkspace = 'industry'),
    },
    {
      id: 'ws-compare',
      title: '切换至 M05 图纸分析工作台',
      subtitle: '执行 V1 / V2 双版本图纸差异对比与重复对象/未闭合多段线质量检查',
      run: () => (store.activeWorkspace = 'compare'),
    },
    {
      id: 'ws-build',
      title: '切换至 M06 参数化空间建模工作台',
      subtitle: '从二维墙体生成多楼层三维建筑并导出标准二进制 GLB 资产',
      run: () => (store.activeWorkspace = 'build'),
    },
    {
      id: 'ws-convert',
      title: '切换至 M07 格式转换工作台',
      subtitle: '执行 STEP / IFC / OBJ / STL -> GLB / STL / OBJ / PLY 及 DXF 结构化导出',
      run: () => (store.activeWorkspace = 'convert'),
    },
    {
      id: 'ws-aiwork',
      title: '切换至 M08 AI 与开放工具工作台',
      subtitle: '确定性工具调用、参数预览确认、Skill 编排、MCP 服务调试与执行审计',
      run: () => (store.activeWorkspace = 'aiwork'),
    },
    {
      id: 'act-upload',
      title: '上传工程图纸或三维模型 (Ctrl+O)',
      subtitle: '支持 DXF、DWG、IFC、STEP、IGES、GLB、OBJ、STL 等只读不可变入库',
      run: () => openQuickUpload(''),
    },
    {
      id: 'act-snapshot',
      title: '保存当前工作区快照 (Ctrl+S)',
      subtitle: '持久化当前激活工作台、图纸/模型版本及显示偏好',
      run: () => void store.saveWorkspaceSnapshot(),
    },
    {
      id: 'act-theme',
      title: `切换画布主题（当前：${store.theme === 'dark' ? '深色工程画布' : '浅色图纸画布'}）`,
      subtitle: '同步切换二维 CAD 与三维模型 WebGL 视口背景主题',
      run: () => {
        store.theme = store.theme === 'dark' ? 'light' : 'dark';
        void store.persistPreferences();
      },
    },
  ];
  const q = commandQuery.value.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (it) => it.title.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q)
  );
});

function runCommandItem(fn: () => void) {
  store.commandPaletteOpen = false;
  fn();
}

defineExpose({
  openQuickUpload,
  triggerDirectFileDialog: () => quickFileInput.value?.click(),
});
</script>

<template>
  <!-- Titlebar -->
  <header class="titlebar">
    <div class="brand">
      <div class="logo">C</div>
      <span>CAD Studio</span>
    </div>

    <nav class="titlebar-menus" aria-label="主菜单">
      <button type="button" @click="openQuickUpload('')">文件</button>
      <button type="button" @click="store.activeWorkspace = 'manage'; store.m01Subpage = 'projects'">工程</button>
      <button type="button" @click="store.theme = store.theme === 'dark' ? 'light' : 'dark'">视图</button>
      <button type="button" @click="store.activeWorkspace = 'industry'">解析</button>
      <button type="button" @click="store.helpDialogOpen = true">帮助</button>
    </nav>

    <div class="titlebar-center">
      <template v-if="store.activeProject">
        <b>{{ store.activeProject.name }}</b>
        <span> · </span>
        <span v-if="store.activeWorkspace === '3d' && store.active3DEntry">
          {{ store.active3DEntry.version.fileName }} ({{ store.active3DEntry.version.versionLabel }})
        </span>
        <span v-else-if="store.active2DEntry">
          {{ store.active2DEntry.version.fileName }} ({{ store.active2DEntry.version.versionLabel }})
        </span>
        <span v-else>本地持久化工作空间</span>
      </template>
      <template v-else>CAD Studio 智能工程图纸与三维资产工作台</template>
    </div>

    <span class="pill ok" v-if="store.health?.sqliteReady">
      V{{ store.health.version }} · {{ store.health.arch.toUpperCase() }} · SQLite 已就绪
    </span>
    <span class="pill warn" v-else>连接本地引擎中...</span>

    <div class="top-actions">
      <input
        ref="quickFileInput"
        type="file"
        style="display: none"
        accept=".dxf,.dwg,.pdf,.ifc,.stp,.step,.igs,.iges,.glb,.gltf,.obj,.stl,.ply"
        @change="onDirectQuickFile"
      />
      <button
        type="button"
        class="top-btn"
        data-testid="btn-open-upload"
        title="上传工程文件或新版本 (Ctrl+O)"
        @click="openQuickUpload('')"
      >
        <SvgIcon name="upload" />
        <span>上传入库</span>
      </button>
      <button
        type="button"
        class="top-btn"
        title="保存当前工作区快照 (Ctrl+S)"
        @click="store.saveWorkspaceSnapshot()"
      >
        <SvgIcon name="save" />
        <span>保存快照</span>
      </button>
      <button
        type="button"
        class="top-btn"
        title="系统设置"
        @click="store.activeWorkspace = 'manage'; store.m01Subpage = 'settings'"
      >
        <SvgIcon name="settings" />
        <span>设置</span>
      </button>
      <button
        type="button"
        class="top-btn"
        data-testid="btn-command-palette"
        title="命令面板 (Ctrl/Cmd + K)"
        @click="store.commandPaletteOpen = true"
      >
        命令
      </button>
      <button type="button" class="top-btn" @click="store.helpDialogOpen = true">帮助</button>
    </div>
  </header>

  <!-- 8-Workspace Ribbon -->
  <section class="ribbon">
    <div class="modes" role="tablist" aria-label="八大主工作区">
      <button
        v-for="tab in workspaceTabs"
        :key="tab.id"
        type="button"
        role="tab"
        :data-testid="`tab-${tab.id}`"
        :aria-selected="store.activeWorkspace === tab.id"
        :class="{
          active: store.activeWorkspace === tab.id,
          'sep-right': tab.sepRight,
          'push-right': tab.pushRight,
        }"
        @click="store.activeWorkspace = tab.id"
      >
        {{ tab.label }}
      </button>
    </div>

    <!-- Contextual Ribbon Actions per Workspace -->
    <div class="ribbon-content">
      <!-- M01 -->
      <template v-if="store.activeWorkspace === 'manage'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'overview' }" @click="store.m01Subpage = 'overview'">
              <SvgIcon name="grid" /><span>工程总览</span>
            </button>
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'projects' }" @click="store.m01Subpage = 'projects'">
              <SvgIcon name="folder" /><span>工程目录</span>
            </button>
            <button type="button" class="rbtn primary" @click="openQuickUpload('')">
              <SvgIcon name="upload" /><span>上传文件</span>
            </button>
          </div>
          <div class="groupname">工程与资源</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'files' }" @click="store.m01Subpage = 'files'">
              <SvgIcon name="file" /><span>文件清单</span>
            </button>
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'versions' }" @click="store.m01Subpage = 'versions'">
              <SvgIcon name="compare" /><span>版本链</span>
            </button>
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'artifacts' }" @click="store.m01Subpage = 'artifacts'">
              <SvgIcon name="export" /><span>成果归档</span>
            </button>
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'jobs' }" @click="store.m01Subpage = 'jobs'">
              <SvgIcon name="table" /><span>任务中心</span>
            </button>
          </div>
          <div class="groupname">数据与版本治理</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'snapshots' }" @click="store.m01Subpage = 'snapshots'">
              <SvgIcon name="save" /><span>工作区快照</span>
            </button>
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'extensions' }" @click="store.m01Subpage = 'extensions'">
              <SvgIcon name="layers" /><span>引擎与合规</span>
            </button>
            <button type="button" class="rbtn" :class="{ active: store.m01Subpage === 'deploy' }" @click="store.m01Subpage = 'deploy'">
              <SvgIcon name="check" /><span>备份与运维</span>
            </button>
          </div>
          <div class="groupname">系统运维</div>
        </div>
      </template>

      <!-- M02 -->
      <template v-else-if="store.activeWorkspace === 'view'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn primary" @click="openQuickUpload('')">
              <SvgIcon name="upload" /><span>打开图纸</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'fit')">
              <SvgIcon name="fit" /><span>全图范围</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'select')">
              <SvgIcon name="cursor" /><span>拾取选择</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'pan')">
              <SvgIcon name="hand" /><span>平移视图</span>
            </button>
          </div>
          <div class="groupname">视口浏览</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="emit('cadAction', 'measure_distance')">
              <SvgIcon name="ruler" /><span>距离测量</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'measure_area')">
              <SvgIcon name="box" /><span>面积测量</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'measure_angle')">
              <SvgIcon name="target" /><span>角度测量</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'measure_coord')">
              <SvgIcon name="search" /><span>坐标拾取</span>
            </button>
          </div>
          <div class="groupname">捕捉与工程测量</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="emit('cadAction', 'patch_line')">
              <SvgIcon name="wall" /><span>闭合补线</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'annotation')">
              <SvgIcon name="file" /><span>批注标记</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'show_all_layers')">
              <SvgIcon name="layers" /><span>全显图层</span>
            </button>
          </div>
          <div class="groupname">派生轻量修正（不改原图）</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="emit('cadAction', 'export_csv')">
              <SvgIcon name="table" /><span>导出 CSV</span>
            </button>
            <button type="button" class="rbtn" @click="emit('cadAction', 'export_json')">
              <SvgIcon name="export" /><span>导出 JSON</span>
            </button>
          </div>
          <div class="groupname">真实图元导出</div>
        </div>
      </template>

      <!-- M03 -->
      <template v-else-if="store.activeWorkspace === '3d'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn primary" @click="openQuickUpload('')">
              <SvgIcon name="upload" /><span>上传模型</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'fit')">
              <SvgIcon name="fit" /><span>重置视角</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'show_all')">
              <SvgIcon name="eye" /><span>全部显示</span>
            </button>
          </div>
          <div class="groupname">三维视口</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="emit('modelAction', 'style_shaded_edges')">
              <SvgIcon name="cube" /><span>着色+边线</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'style_wireframe')">
              <SvgIcon name="grid" /><span>线框模式</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'style_xray')">
              <SvgIcon name="layers" /><span>半透透视</span>
            </button>
          </div>
          <div class="groupname">材质与显示</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="emit('modelAction', 'toggle_section')">
              <SvgIcon name="scan" /><span>剖切开关</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'measure_3d')">
              <SvgIcon name="ruler" /><span>三维点距</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'toggle_link2d')">
              <SvgIcon name="compare" /><span>二三维联动</span>
            </button>
          </div>
          <div class="groupname">分析与联动</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="emit('modelAction', 'export_glb')">
              <SvgIcon name="export" /><span>导出 GLB</span>
            </button>
            <button type="button" class="rbtn" @click="emit('modelAction', 'export_attrs_csv')">
              <SvgIcon name="table" /><span>构件表 CSV</span>
            </button>
          </div>
          <div class="groupname">资产导出</div>
        </div>
      </template>

      <!-- M04 -->
      <template v-else-if="store.activeWorkspace === 'industry'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn primary" @click="store.runRuleExtraction('device')">
              <SvgIcon name="scan" /><span>提取设备点位</span>
            </button>
            <button type="button" class="rbtn" @click="store.runRuleExtraction('space')">
              <SvgIcon name="box" /><span>识别闭合空间</span>
            </button>
            <button type="button" class="rbtn" @click="store.runRuleExtraction('pipe')">
              <SvgIcon name="rule" /><span>管线拓扑追踪</span>
            </button>
            <button type="button" class="rbtn" @click="store.runRuleExtraction('table_row')">
              <SvgIcon name="table" /><span>提取工程表格</span>
            </button>
          </div>
          <div class="groupname">确定性规则解析引擎</div>
        </div>
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="store.confirmAllCurrentCategoryObjects()">
              <SvgIcon name="check" /><span>批量确认校核</span>
            </button>
            <button type="button" class="rbtn" @click="store.activeWorkspace = 'view'">
              <SvgIcon name="eye" /><span>回看二维原图</span>
            </button>
          </div>
          <div class="groupname">人工校核闭环</div>
        </div>
      </template>

      <!-- M05 -->
      <template v-else-if="store.activeWorkspace === 'compare'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn primary" @click="store.runVersionDiffAnalysis(20)">
              <SvgIcon name="compare" /><span>执行版本对比</span>
            </button>
            <button type="button" class="rbtn" @click="openQuickUpload(store.active2DEntry?.resource.id ?? '')">
              <SvgIcon name="upload" /><span>上传对比新版</span>
            </button>
          </div>
          <div class="groupname">双版本差异定位</div>
        </div>
      </template>

      <!-- M06 -->
      <template v-else-if="store.activeWorkspace === 'build'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn" @click="store.activeWorkspace = 'view'">
              <SvgIcon name="wall" /><span>返回二维补线</span>
            </button>
            <button type="button" class="rbtn primary" @click="store.activeWorkspace = '3d'">
              <SvgIcon name="cube" /><span>前往三维工作台</span>
            </button>
          </div>
          <div class="groupname">白箱参数化三维建模</div>
        </div>
      </template>

      <!-- M07 -->
      <template v-else-if="store.activeWorkspace === 'convert'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn primary" @click="openQuickUpload('')">
              <SvgIcon name="upload" /><span>添加待转文件</span>
            </button>
            <button type="button" class="rbtn" @click="store.activeWorkspace = 'manage'; store.m01Subpage = 'artifacts'">
              <SvgIcon name="export" /><span>查看已归档成果</span>
            </button>
          </div>
          <div class="groupname">格式转换与结构化输出</div>
        </div>
      </template>

      <!-- M08 -->
      <template v-else-if="store.activeWorkspace === 'aiwork'">
        <div class="rgroup">
          <div class="ritems">
            <button type="button" class="rbtn primary" @click="store.refreshProjectData()">
              <SvgIcon name="ai" /><span>同步工程上下文</span>
            </button>
            <button type="button" class="rbtn" @click="store.activeWorkspace = 'industry'">
              <SvgIcon name="scan" /><span>查看解析台账</span>
            </button>
          </div>
          <div class="groupname">AI 意图规划 · 确定性工具执行 · MCP 开放协议</div>
        </div>
      </template>
    </div>
  </section>

  <!-- Upload Resource / Version Modal -->
  <div v-if="store.uploadModalOpen" class="modal-backdrop" @click.self="store.uploadModalOpen = false">
    <div class="modal-box" role="dialog" aria-label="工程文件不可变入库">
      <div class="modal-head">
        <span>{{ store.uploadTargetResourceId ? '上传资源新版本（保留历史不可变版本）' : '上传工程图纸或三维模型' }}</span>
        <button type="button" class="btn" @click="store.uploadModalOpen = false">关闭</button>
      </div>
      <div class="modal-body">
        <div class="info-callout" style="margin-bottom: 12px">
          <b>原始文件不可变原则：</b>上传文件自动计算 SHA-256 并以只读权限落盘持久化。支持二维图纸
          <code>.dxf</code>、<code>.dwg</code>、矢量工程图 <code>.pdf</code> 及三维模型
          <code>.ifc</code>、<code>.stp/.step</code>、<code>.igs/.iges</code>、<code>.glb/.gltf</code>、<code>.obj</code>、<code>.stl</code>、<code>.ply</code>。
        </div>

        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 12px; color: #5b6f85; margin-bottom: 4px">归属版本链（可选追加 V2/V3 新版）</label>
          <select v-model="store.uploadTargetResourceId" class="input-sm" style="height: 32px">
            <option value="">＋ 新建独立文件资源 (V1)</option>
            <option v-for="r in store.resources" :key="r.id" :value="r.id">
              追加新版本至：{{ r.name }} ({{ r.format }} · 当前 {{ r.versionCount }} 个版本)
            </option>
          </select>
        </div>

        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 12px; color: #5b6f85; margin-bottom: 4px">选择本地工程文件</label>
          <input
            data-testid="modal-file-input"
            type="file"
            class="input-sm"
            style="height: 34px; padding-top: 5px"
            accept=".dxf,.dwg,.pdf,.ifc,.stp,.step,.igs,.iges,.glb,.gltf,.obj,.stl,.ply"
            @change="onModalFilePicked"
          />
        </div>

        <div v-if="isPickedPdf" style="margin-bottom: 10px">
          <label style="display: block; font-size: 12px; color: #5b6f85; margin-bottom: 4px">
            PDF 矢量工程图预处理比例尺 (1 : N，入库后也可随时无损重标定)
          </label>
          <select v-model.number="uploadPdfScale" class="input-sm" style="height: 32px">
            <option :value="1">1 : 1 (按图面物理毫米提取)</option>
            <option :value="50">1 : 50 (大样 / 室内详图)</option>
            <option :value="100">1 : 100 (标准建筑平面 / 机电图，默认)</option>
            <option :value="200">1 : 200 (大型厂房 / 园区平面)</option>
            <option :value="500">1 : 500 (总平面道路地块图)</option>
          </select>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 140px; gap: 10px">
          <div>
            <label style="display: block; font-size: 12px; color: #5b6f85; margin-bottom: 4px">资源显示名称（可选）</label>
            <input v-model="uploadDisplayName" class="input-sm" placeholder="默认按文件名命名" />
          </div>
          <div>
            <label style="display: block; font-size: 12px; color: #5b6f85; margin-bottom: 4px">版本标签（可选）</label>
            <input v-model="uploadVersionLabel" class="input-sm" placeholder="如 V2 变更版" />
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" @click="store.uploadModalOpen = false">取消</button>
        <button
          type="button"
          class="btn primary"
          data-testid="modal-upload-submit"
          @click="submitUploadModal"
        >
          确认不可变入库并打开
        </button>
      </div>
    </div>
  </div>

  <!-- Command Palette (Ctrl/Cmd + K) -->
  <div v-if="store.commandPaletteOpen" class="modal-backdrop" @click.self="store.commandPaletteOpen = false">
    <div class="modal-box" role="dialog" aria-label="命令面板">
      <div class="modal-head">
        <span>快捷命令面板 (Ctrl / Cmd + K)</span>
        <button type="button" class="btn" @click="store.commandPaletteOpen = false">Esc</button>
      </div>
      <div class="modal-body">
        <input
          v-model="commandQuery"
          class="input-sm"
          style="height: 34px; margin-bottom: 10px"
          placeholder="输入工作台或命令关键字，如：三维、解析、对比、上传、快照..."
          autofocus
        />
        <div style="display: flex; flex-direction: column; gap: 6px; max-height: 340px; overflow: auto">
          <button
            v-for="cmd in commandItems"
            :key="cmd.id"
            type="button"
            style="text-align: left; border: 1px solid #d5dfe9; border-radius: 4px; padding: 9px 11px; background: #f9fbfd"
            @click="runCommandItem(cmd.run)"
          >
            <div style="font-weight: 700; color: #1f3c5a; font-size: 12.5px">{{ cmd.title }}</div>
            <div style="font-size: 11px; color: #6c8095; margin-top: 2px">{{ cmd.subtitle }}</div>
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Product Guide Modal -->
  <div v-if="store.helpDialogOpen" class="modal-backdrop" @click.self="store.helpDialogOpen = false">
    <div class="modal-box" style="width: 620px" role="dialog" aria-label="使用与架构说明">
      <div class="modal-head">
        <span>CAD Studio · 工程图纸与三维资产工作台说明</span>
        <button type="button" class="btn" @click="store.helpDialogOpen = false">关闭</button>
      </div>
      <div class="modal-body">
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
          <div class="info-callout">
            <b>二维 CAD 真实引擎 (M02/M04/M05)</b><br />
            基于 MLightCAD MIT 内核本地渲染 DXF 图纸，提取真实图层、图元、图块属性、文字与尺寸；DWG 支持头部二进制识别与进程隔离转换器桥接。
          </div>
          <div class="info-callout">
            <b>三维与 BIM 离线引擎 (M03/M06/M07)</b><br />
            基于 Online3DViewer + 本地 WebIFC WASM + 本地 OCCT WASM，零外部 CDN 依赖解析 IFC、STEP、IGES、GLB、OBJ、STL，完整保留 BIM 空间树与属性集。
          </div>
          <div class="info-callout">
            <b>原图不可变与来源可追溯</b><br />
            所有上传图纸与模型均以只读 SHA-256 版本存储；测量、补线、设备提取与三维建模均以派生对象或新成果输出，包含 SourceReference 句柄证据链。
          </div>
          <div class="info-callout">
            <b>AI 与确定性计算严格分离 (M08)</b><br />
            坐标、距离、面积、拓扑与几何生成全部由确定性程序计算；所有写入或导出操作均须经过参数预览、人工确认与 SQLite 审计记录。
          </div>
        </div>
        <div style="margin-top: 12px; font-size: 11.5px; color: #5b6f84">
          快捷键：<code>Ctrl/Cmd + K</code> 打开命令面板 · <code>Ctrl/Cmd + O</code> 上传入库 ·
          <code>Ctrl/Cmd + S</code> 保存工作区快照 · <code>Esc</code> 关闭弹窗或取消当前测量工具。
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn primary" @click="store.helpDialogOpen = false">知道了</button>
      </div>
    </div>
  </div>
</template>
