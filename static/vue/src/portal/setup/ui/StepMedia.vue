<script setup lang="ts">
/**
 * Step 3 — media directory, API credentials, and the "other sources" accordion.
 *
 * Two columns: the path on the left, the two always-visible sources on the right.
 * Everything here is optional and can be filled in later in Settings, so this
 * step has no validator and no error state.
 *
 * DEPARTURE 3 — the alignment hack this replaces.
 *
 * The screen this port replaces lined the media-directory input up with the
 * first credential group by inserting a spacer element that rendered nothing:
 *
 *   SetupApp.vue:600  <div class="keys-group-title setup-media-title-gap"
 *                          aria-hidden="true">&nbsp;</div>
 *   style.css:440     .setup-media-title-gap { visibility: hidden; height: 50.5px }
 *
 * with a comment explaining that 50.5px was "gap + 10px + label row 18px +
 * field gap 4px ≈ 50.5px" — a hand-measured sum of four other components'
 * spacing. It breaks the moment a font metric, a padding value or a language
 * changes any of them, and it is invisible in the DOM unless you know to look.
 * Here both cells begin with a heading row and the grid is `align-items: start`,
 * so the inputs line up because the STRUCTURE lines them up. There is no number
 * to keep in sync and nothing hidden from anyone.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import Collapse from './Collapse.vue'
import type { CredentialSourceId } from '../types'
import { useWizard } from '../wizard'

const { t } = useI18n()
const { form, credentials, otherSourcesOpen, toggleOtherSources } = useWizard()

const emit = defineEmits<{ help: [text: string] }>()

interface Field {
  readonly key: string
  readonly label: string
}

interface SourceGroup {
  readonly id: CredentialSourceId
  readonly name: string
  readonly fields: readonly Field[]
}

/**
 * The backend schema (misc.py `_SETUP_PER_SITE_KEYS`), ported verbatim:
 * uid+key, login+key.
 */
const PRIMARY_SOURCES = computed<readonly SourceGroup[]>(() => [
  {
    id: 'rule34',
    name: 'rule34',
    fields: [
      { key: 'uid', label: t('portal.setup.credUid') },
      { key: 'key', label: t('portal.setup.credKey') },
    ],
  },
  {
    id: 'danbooru',
    name: 'danbooru',
    fields: [
      { key: 'login', label: t('portal.setup.credLogin') },
      { key: 'apiKey', label: t('portal.setup.credApiKey') },
    ],
  },
])

const OTHER_SOURCES = computed<readonly SourceGroup[]>(() => [
  {
    id: 'nhentai',
    name: 'nhentai',
    fields: [{ key: 'key', label: t('portal.setup.credApiKey') }],
  },
  {
    id: 'ehentai',
    name: 'ehentai',
    fields: [{ key: 'key', label: t('portal.setup.credApiKey') }],
  },
  {
    id: 'joyreactor',
    name: 'joyreactor',
    fields: [
      { key: 'username', label: t('portal.setup.credUsername') },
      { key: 'password', label: t('portal.setup.credPassword') },
    ],
  },
])

const accordionLabel = computed(() =>
  otherSourcesOpen.value
    ? t('portal.setup.otherSourcesHide')
    : t('portal.setup.otherSourcesShow'),
)

function helpFor(id: CredentialSourceId): string {
  if (id === 'rule34') return t('portal.setup.helpRule34')
  if (id === 'danbooru') return t('portal.setup.helpDanbooru')
  return t('portal.setup.helpOtherSources')
}

function inputId(source: CredentialSourceId, key: string): string {
  return `mv-setup-${source}-${key}`
}

/** The wire key is `key` for danbooru's API key on the server too (misc.py). */
function fieldKey(field: Field): string {
  return field.key === 'apiKey' ? 'key' : field.key
}
</script>

<template>
  <div class="setup-step-body">
    <h2 class="setup-step-heading" data-step-heading tabindex="-1">
      {{ t('portal.setup.titleMedia') }}
    </h2>

    <!-- The two cells open with a heading row each, so the input under the left
         heading and the input under the right heading start at the same y because
         the grid says so. No spacer, no measured 50.5px. -->
    <div class="setup-media-row">
      <section
        class="setup-section"
        @mouseenter="emit('help', t('portal.setup.helpMediaDir'))"
        @mouseleave="emit('help', '')"
      >
        <h3 class="keys-group-title">{{ t('portal.setup.mediaDir') }}</h3>
        <div class="portal-field">
          <!-- The heading row above IS the visible label; repeating it as a
               label caption printed the same two words twice. The input keeps an
               accessible name, it just does not print a second one. -->
          <label class="visually-hidden" for="mv-setup-mediadir">{{ t('portal.setup.mediaDir') }}</label>
          <input
            id="mv-setup-mediadir"
            v-model="form.mediaDir"
            type="text"
            name="media_dir"
            :placeholder="t('portal.setup.mediaDirPlaceholder')"
            spellcheck="false"
            @focus="emit('help', t('portal.setup.helpMediaDir'))"
            @blur="emit('help', '')"
          />
        </div>
      </section>

      <section class="setup-section">
        <h3 class="keys-group-title">{{ t('portal.setup.apiKeysSection') }}</h3>
        <div class="keys-grid">
          <div
            v-for="source in PRIMARY_SOURCES"
            :key="source.id"
            class="keys-group"
            @mouseenter="emit('help', helpFor(source.id))"
            @mouseleave="emit('help', '')"
          >
            <h4 class="keys-group-name">{{ source.name }}</h4>
            <div
              v-for="field in source.fields"
              :key="field.key"
              class="portal-field"
            >
              <label :for="inputId(source.id, fieldKey(field))">{{ field.label }}</label>
              <input
                :id="inputId(source.id, fieldKey(field))"
                v-model="credentials[source.id][fieldKey(field)]"
                type="text"
                :name="`${source.id}_${fieldKey(field)}`"
                autocomplete="off"
                spellcheck="false"
              />
            </div>
          </div>
        </div>
      </section>
    </div>

    <Collapse :open="otherSourcesOpen" :label="accordionLabel" @toggle="toggleOtherSources">
      <div
        v-for="source in OTHER_SOURCES"
        :key="source.id"
        class="keys-group"
        @mouseenter="emit('help', helpFor(source.id))"
        @mouseleave="emit('help', '')"
      >
        <h4 class="keys-group-name">{{ source.name }}</h4>
        <div v-for="field in source.fields" :key="field.key" class="portal-field">
          <label :for="inputId(source.id, field.key)">{{ field.label }}</label>
          <input
            :id="inputId(source.id, field.key)"
            v-model="credentials[source.id][field.key]"
            type="text"
            :name="`${source.id}_${field.key}`"
            :autocomplete="field.key === 'password' ? 'new-password' : 'off'"
            spellcheck="false"
          />
        </div>
      </div>
    </Collapse>
  </div>
</template>
