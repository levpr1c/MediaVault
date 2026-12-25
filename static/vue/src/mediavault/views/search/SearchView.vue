<script setup lang="ts">
// Мигрированный ContentSearch (решение 3, D1). ContentSearch сам читает
// window.location.search (?site= / ?q=) на mount — deep-link
// /mediavault/search?site=nhentai преселектит источник (B4 + F5).
//
// Obsidian-тема разделяет один атрибут с маршрутом галереи: он даёт поиску ту же
// монохромную палитру, хедер и лайтбокс, а search-obsidian.css добавляет к нему
// только контроль/поверхности самого поиска. Атрибут ставится и снимается этим
// маршрутом, поэтому /comics, /new и остальные сборки его не видят.
import { onBeforeUnmount, onMounted } from 'vue'
import ContentSearch from '../../components/ContentSearch.vue'
import './search-obsidian.css'

onMounted(() => {
  document.documentElement.dataset.gvTheme = 'obsidian'
})
onBeforeUnmount(() => {
  delete document.documentElement.dataset.gvTheme
})
</script>

<template>
  <ContentSearch />
</template>
