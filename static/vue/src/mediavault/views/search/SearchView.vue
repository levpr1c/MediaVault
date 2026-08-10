<script setup lang="ts">
// Мигрированный ContentSearch (решение 3, D1). ContentSearch сам читает
// window.location.search (?site= / ?q=) на mount — deep-link
// /mediavault/search?site=nhentai преселектит источник (B4 + F5).
import ContentSearch from '../../components/ContentSearch.vue'
</script>

<template>
  <ContentSearch />
</template>
