<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useStudioStore } from './stores/studio';
import TopChrome from './components/TopChrome.vue';
import M01ProjectCenter from './workspaces/M01ProjectCenter.vue';
import M02CadWorkbench from './workspaces/M02CadWorkbench.vue';
import M03ModelWorkbench from './workspaces/M03ModelWorkbench.vue';
import M04ParsingWorkbench from './workspaces/M04ParsingWorkbench.vue';
import M05AnalysisWorkbench from './workspaces/M05AnalysisWorkbench.vue';
import M06ParametricWorkbench from './workspaces/M06ParametricWorkbench.vue';
import M07ConvertWorkbench from './workspaces/M07ConvertWorkbench.vue';
import M08AiOpenWorkbench from './workspaces/M08AiOpenWorkbench.vue';

const store = useStudioStore();
const topChromeRef = ref<InstanceType<typeof TopChrome> | null>(null);
const cadWorkbenchRef = ref<InstanceType<typeof M02CadWorkbench> | null>(null);
const modelWorkbenchRef = ref<InstanceType<typeof M03ModelWorkbench> | null>(null);

const formattedCursor = computed(() => {
  const drwScale = store.activeDrawing?.coordinateSystem.unitToMeterScale ?? 0.001;
  const factor = store.displayUnit === 'm' ? drwScale : drwScale * 1000;
  const x = (store.cursorWcs.x * factor).toFixed(store.precision);
  const y = (store.cursorWcs.y * factor).toFixed(store.precision);
  return `X: ${x}  Y: ${y} ${store.displayUnit}`;
});

const workspaceTitleMap: Record<string, string> = {
  manage: 'M01 工程中心',
  view: 'M02 二维 CAD 工作台',
  '3d': 'M03 三维模型工作台',
  industry: 'M04 图纸解析工作台',
  compare: 'M05 图纸分析工作台',
  build: 'M06 参数化空间建模',
  convert: 'M07 格式转换工作台',
  aiwork: 'M08 AI 与开放工具',
};

function onCadRibbonAction(action: string) {
  cadWorkbenchRef.value?.handleExternalAction(action);
}

function onModelRibbonAction(action: string) {
  modelWorkbenchRef.value?.handleExternalAction(action);
}

function handleGlobalKeydown(ev: KeyboardEvent) {
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    store.commandPaletteOpen = !store.commandPaletteOpen;
  } else if (mod && ev.key.toLowerCase() === 'o') {
    ev.preventDefault();
    topChromeRef.value?.openQuickUpload('');
  } else if (mod && ev.key.toLowerCase() === 's') {
    ev.preventDefault();
    void store.saveWorkspaceSnapshot();
  } else if (ev.key === 'Escape') {
    if (store.commandPaletteOpen) store.commandPaletteOpen = false;
    else if (store.helpDialogOpen) store.helpDialogOpen = false;
    else if (store.uploadModalOpen) store.uploadModalOpen = false;
    else cadWorkbenchRef.value?.handleExternalAction('cancel_tool');
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown);
  void store.bootstrap();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>

<template>
  <div class="studio-shell" data-testid="cad-studio-shell">
    <TopChrome
      ref="topChromeRef"
      @cad-action="onCadRibbonAction"
      @model-action="onModelRibbonAction"
    />

    <!-- Active Workspace Stage -->
    <M01ProjectCenter v-if="store.activeWorkspace === 'manage'" />
    <M02CadWorkbench v-else-if="store.activeWorkspace === 'view'" ref="cadWorkbenchRef" />
    <M03ModelWorkbench v-else-if="store.activeWorkspace === '3d'" ref="modelWorkbenchRef" />
    <M04ParsingWorkbench v-else-if="store.activeWorkspace === 'industry'" />
    <M05AnalysisWorkbench v-else-if="store.activeWorkspace === 'compare'" />
    <M06ParametricWorkbench v-else-if="store.activeWorkspace === 'build'" />
    <M07ConvertWorkbench v-else-if="store.activeWorkspace === 'convert'" />
    <M08AiOpenWorkbench v-else-if="store.activeWorkspace === 'aiwork'" />

    <!-- Bottom Engineering Status Bar -->
    <footer class="statusbar" data-testid="studio-statusbar">
      <span class="ok">● 本地引擎就绪</span>
      <span class="sep"></span>
      <span><b>{{ workspaceTitleMap[store.activeWorkspace] }}</b></span>
      <span class="sep"></span>
      <span>本地工程坐标 (Local WCS, 未伪造 WGS84)</span>
      <span class="sep"></span>
      <span v-if="['view', 'industry', 'compare'].includes(store.activeWorkspace)">
        {{ formattedCursor }}
      </span>
      <span v-else-if="store.activeWorkspace === '3d' && store.activeModel">
        单位: {{ store.activeModel.coordinateSystem.unit }} · 节点 {{ store.activeModel.nodeCount }}
      </span>
      <span v-else>
        显示单位: {{ store.displayUnit }} ({{ store.precision }} 位小数)
      </span>
      <span class="sep"></span>
      <span>原件只读不可变 (SHA-256 校验开启)</span>
      <div style="flex: 1"></div>
      <span>主题: {{ store.theme === 'dark' ? '深色画布' : '浅色画布' }}</span>
      <span class="sep"></span>
      <span>零外部 CDN 离线模式</span>
    </footer>

    <!-- Toast Feedback -->
    <div v-if="store.toastMessage" class="toast-banner" role="status">
      {{ store.toastMessage }}
    </div>
  </div>
</template>
