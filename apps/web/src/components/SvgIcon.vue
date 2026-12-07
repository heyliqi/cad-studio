<script setup lang="ts">
defineProps<{
  name: string;
}>();
</script>

<template>
  <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
    <template v-if="name === 'file'">
      <path d="M7 3h7l4 4v14H7zM14 3v5h4M10 12h5M10 16h5" />
    </template>
    <template v-else-if="name === 'folder'">
      <path d="M3 6h7l2 3h11v10H3zM3 9h9" />
    </template>
    <template v-else-if="name === 'open' || name === 'upload'">
      <path d="M3 15v5h18v-5M12 15V4M7 9l5-5 5 5" />
    </template>
    <template v-else-if="name === 'save'">
      <path d="M4 3h13l3 3v15H4zM8 3v6h8V3M8 21v-7h8v7" />
    </template>
    <template v-else-if="name === 'layers'">
      <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5" />
    </template>
    <template v-else-if="name === 'cursor'">
      <path d="m5 3 14 10-7 1-3 7z" />
    </template>
    <template v-else-if="name === 'hand'">
      <path d="M8 11V5a1.5 1.5 0 0 1 3 0v5V4a1.5 1.5 0 0 1 3 0v6V5a1.5 1.5 0 0 1 3 0v7c0 5-3 8-7 8-3.5 0-5.5-2-7-5l-1.5-3a1.5 1.5 0 0 1 2.5-1.5L6 13" />
    </template>
    <template v-else-if="name === 'box'">
      <path d="M4 4h16v16H4z" stroke-dasharray="3 2" />
      <path d="M3 3h3v3H3zM18 18h3v3h-3z" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
    </template>
    <template v-else-if="name === 'target'">
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </template>
    <template v-else-if="name === 'cube'">
      <path d="m12 3 9 5v8l-9 5-9-5V8zM3 8l9 5 9-5M12 13v8" />
    </template>
    <template v-else-if="name === 'scan'">
      <path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5M3 12h18" />
      <path d="M9 8h6v8H9z" />
    </template>
    <template v-else-if="name === 'ruler'">
      <path d="m3 17 14-14 4 4L7 21zM7 13l3 3M11 9l3 3M15 5l3 3" />
    </template>
    <template v-else-if="name === 'table'">
      <rect x="3" y="4" width="18" height="16" rx="1" />
      <path d="M3 10h18M3 15h18M10 4v16" />
    </template>
    <template v-else-if="name === 'filter'">
      <path d="M3 4h18l-7 9v6l-4 2v-8z" />
    </template>
    <template v-else-if="name === 'check'">
      <circle cx="12" cy="12" r="9" />
      <path d="m7.5 12 3 3 6-6" />
    </template>
    <template v-else-if="name === 'export'">
      <path d="M3 15v5h18v-5M12 3v12M7 10l5 5 5-5" />
    </template>
    <template v-else-if="name === 'rule'">
      <path d="M4 6h16M4 12h16M4 18h16" />
      <circle cx="9" cy="6" r="2" />
      <circle cx="15" cy="12" r="2" />
      <circle cx="10" cy="18" r="2" />
    </template>
    <template v-else-if="name === 'wall'">
      <path d="M3 4h18v16H3zM3 9h18M3 14h18M9 4v5M15 9v5M9 14v6" />
    </template>
    <template v-else-if="name === 'compare'">
      <rect x="3" y="4" width="7" height="16" rx="1" />
      <rect x="14" y="4" width="7" height="16" rx="1" />
      <path d="M10 12h4" />
    </template>
    <template v-else-if="name === 'zoom'">
      <circle cx="10" cy="10" r="6" />
      <path d="m14.5 14.5 6 6M7 10h6M10 7v6" />
    </template>
    <template v-else-if="name === 'fit'">
      <path d="M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6M8 8h8v8H8z" />
    </template>
    <template v-else-if="name === 'grid'">
      <path d="M3 3h18v18H3zM9 3v18M15 3v18M3 9h18M3 15h18" />
    </template>
    <template v-else-if="name === 'ai'">
      <path d="m12 2 2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z" />
    </template>
    <template v-else-if="name === 'settings'">
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2.2 2.2M16.8 16.8 19 19M5 19l2.2-2.2M16.8 7.2 19 5" />
    </template>
    <template v-else-if="name === 'eye'">
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </template>
    <template v-else>
      <circle cx="12" cy="12" r="8" />
    </template>
  </svg>
</template>
