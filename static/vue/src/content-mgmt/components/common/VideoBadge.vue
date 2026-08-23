<template>
  <!-- cs-vid-badge pattern 1:1 (mediavault ContentSearchCard.vue markup :144-148,
       CSS :248-263; documented in static/vue/AGENTS.md «VIDEO BADGE»).
       Place inside a relatively-positioned thumb container, over the img. -->
  <span class="cs-vid-badge">
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
      <polygon points="5,3 19,12 5,21" />
    </svg>
  </span>
</template>

<style scoped>
.cs-vid-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
}
</style>
