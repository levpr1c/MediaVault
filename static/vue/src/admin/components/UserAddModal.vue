<script setup lang="ts">
/**
 * UserAddModal — форма создания пользователя (админка).
 * Extracted from admin/views/AccessView.vue verbatim (state + template).
 */
import { reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck, PhX } from '@phosphor-icons/vue'
import { useNotify } from '../../shared/notify'
import ModalShell from '../../shared/modal/ModalShell.vue'
import { useAdminStore } from '../stores/useAdminStore'

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const store = useAdminStore()
const { notify } = useNotify()

const addForm = reactive({ username: '', password: '', role: 'user' })

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function submitAdd(): Promise<void> {
  try {
    await store.addUser(addForm.username.trim(), addForm.password, addForm.role)
    notify(t('admin.access.userAdded'), 'success')
    emit('close')
  } catch (err) {
    notify(errorText(err), 'error')
  }
}
</script>

<template>
  <ModalShell overlay-class="uv-modal" panel-class="uv-modal-box uv-modal-add" @close="$emit('close')">
      <div class="uv-modal-header">
        <h3 class="uv-modal-title">{{ t('admin.access.add') }}</h3>
        <button class="uv-modal-close" @click="$emit('close')"><PhX /></button>
      </div>
      <div class="uv-modal-body">
        <label class="uv-field">
          <span class="uv-field-label">{{ t('admin.access.username') }}</span>
          <input id="uv-add-username" v-model="addForm.username" class="uv-input" type="text" />
        </label>
        <label class="uv-field">
          <span class="uv-field-label">{{ t('admin.access.password') }}</span>
          <input id="uv-add-password" v-model="addForm.password" class="uv-input" type="password" />
        </label>
        <label class="uv-field">
          <span class="uv-field-label">{{ t('admin.access.role') }}</span>
          <select id="uv-add-role" v-model="addForm.role" class="uv-input">
            <option value="user">{{ t('admin.access.roleUser') }}</option>
            <option value="admin">{{ t('admin.access.roleAdmin') }}</option>
          </select>
        </label>
      </div>
      <div class="uv-modal-actions">
        <button class="uv-btn uv-modal-cancel" @click="$emit('close')">{{ t('common.cancel') }}</button>
        <button class="uv-btn uv-btn-primary uv-add-submit" @click="submitAdd">
          <PhCheck class="uv-btn-icon" />
          {{ t('admin.access.add') }}
        </button>
      </div>
  </ModalShell>
</template>
