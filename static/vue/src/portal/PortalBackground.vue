<script setup lang="ts">
/**
 * Фоновый mesh для login/setup (prototype v4 — чистый CSS, без three.js).
 * Рендерится только когда на <html> стоит data-three-bg="1" (управляется
 * backend-флагом three_bg). data-no-effects на <html> гасит анимацию и зерно
 * через CSS — здесь явной логики не требуется.
 */
</script>

<template>
  <div class="portal-bg" aria-hidden="true">
    <div class="layer l1"></div>
    <div class="layer l2"></div>
    <div class="layer l3"></div>
    <div class="conic"></div>
  </div>
  <div class="grain" aria-hidden="true"></div>
</template>
