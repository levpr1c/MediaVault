/**
 * D1 фронт-гейт: чтение прав текущей сессии для MediaVault SPA-шелла.
 *
 * Сервер (src/app/routes/pages.py `_mv_shell_auth`) кладёт role + permissions
 * в data-атрибуты корневого `#app` (templates/mediavault.html) при каждом
 * рендере шелла — зеркало require_auth: role из сессии, permissions из
 * users.permissions (JSON-строка {perm: bool}).
 *
 * Отсутствие атрибутов (#app нет / data-role пуст — тесты, dev-сборка)
 * трактуется как «разрешено»: настоящий гейт — бэкенд
 * (require_permission('download')), здесь только UX-скрытие кнопок.
 */

import { hasPerm } from '../../admin/utils/hasPerm'

export interface ShellAuth {
  role: string | null
  permissions: string | null
}

export function readShellAuth(): ShellAuth {
  const el = document.getElementById('app')
  return {
    role: el?.dataset.role || null,
    permissions: el?.dataset.permissions || null,
  }
}

/** Право download для текущей сессии (кнопки «Скачать» в контент-поиске). */
export function canDownloadContentSearch(): boolean {
  const { role, permissions } = readShellAuth()
  if (role === null) return true
  return hasPerm(role, permissions, 'download')
}
