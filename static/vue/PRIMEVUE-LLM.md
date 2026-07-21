# PrimeVue LLM Reference

> Quick reference for AI assistants working with PrimeVue + Vue 3 + Tailwind

## Setup

```ts
// main.ts
import { createApp } from 'vue'
import PrimeVue from 'primevue/config'
import App from './App.vue'

const app = createApp(App)
app.use(PrimeVue, { unstyled: true })
app.mount('#app')
```

## Unstyled Mode

```ts
app.use(PrimeVue, { unstyled: true })
```

PrimeVue renders with NO built-in styles — use Tailwind or custom CSS.

## Components

```vue
<script setup>
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
</script>

<template>
  <Button label="Click" />
  <InputText v-model="value" />
</template>
```

## Auto Import (Recommended)

```ts
// vite.config.ts
import Components from 'unplugin-vue-components/vite'
import { PrimeVueResolver } from '@primevue/auto-import-resolver'

export default defineConfig({
  plugins: [
    vue(),
    Components({ resolvers: [PrimeVueResolver()] })
  ]
})
```

Now you can use `<Button>` without importing.

## Pass Through (PT)

PrimeVue uses Pass Through for styling. Each component accepts `pt` prop:

```vue
<Button :pt="{ root: 'bg-blue-500 text-white' }">Styled</Button>
```

Or global config:
```ts
app.use(PrimeVue, {
  pt: {
    button: {
      root: 'bg-blue-500 text-white rounded-lg'
    }
  }
})
```

## Key Components

| Component | Import Path |
|-----------|-------------|
| Button | `primevue/button` |
| InputText | `primevue/inputtext` |
| Dialog | `primevue/dialog` |
| DataTable | `primevue/datatable` |
| Column | `primevue/column` |
| Dropdown | `primevue/dropdown` |
| MultiSelect | `primevue/multiselect` |
| Checkbox | `primevue/checkbox` |
| ToggleSwitch | `primevue/toggleswitch` |
| InputNumber | `primevue/inputnumber` |
| Slider | `primevue/slider` |
| Toast | `primevue/toast` |
| ConfirmDialog | `primevue/confirmdialog` |

## Icons

```vue
<script setup>
import ArrowLeft from '@primeicons/vue/arrowleft'
import Search from '@primeicons/vue/search'
</script>

<template>
  <ArrowLeft :size="20" />
  <Search :size="16" />
</template>
```

## PrimeVue + Tailwind

In unstyled mode, apply Tailwind classes directly or via PT:

```vue
<template>
  <Button class="bg-blue-500 hover:bg-blue-600 text-white">
    Tailwind Button
  </Button>
</template>
```

## Useful Links

- Docs: https://primevue.dev/
- GitHub: https://github.com/primefaces/primevue
- Tailwind Integration: https://primevue.dev/tailwind/
- Pass Through: https://primevue.dev/passthrough/
