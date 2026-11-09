# Security gates — mutation-test manifest (pass 3)

Один вопрос на этот проход: **какой тест реально защищает каждый гейт?** Метод — не чтение
1100 тестов, а мутация: скопировать файл в `/tmp/opencode/breach/`, сломать ровно один гейт,
прогнать **узкий** набор сьютов, записать результат, восстановить файл из побайтовой копии и
проверить `sha256sum`. Никаких `git checkout/stash/clean/reset` — восстановление только из копии.

Каждая строка ниже проверена отдельно, на свежем дереве, без накопленных мутаций.

- Базовая линия выбранных pytest-файлов на чистом дереве: **279 passed / 0 skipped** (`dist/` собран).
- Восстановление после каждого прогона: `sha256sum -c /tmp/opencode/breach/CLEAN.sha256` → все
  10 файлов `ЦЕЛ` (byte-identical). Финальный `git status` не содержит ни одного изменённого
  source-файла — только `tests/`, `docs/` и этот документ.

> **Дерево сдвинулось посреди прохода.** Пока шёл прогон, параллельная сессия закоммитила
> `6d8686c` («Анонимная статика сужена до манифеста сборки»), который переписал
> `src/app/static_cache.py` (префиксы → точный манифест `dist/prelogin-assets.json`),
> добавил 6 строк в `src/app/__init__.py` и заменил 230 строк в `tests/test_static_gate.py`.
> Поэтому строки 2, 3 и 10 **перепроверены заново на новом HEAD** (результаты ниже — уже они), а
> цитаты строк даны по `6d8686c`. Мутации в этот коммит не попали: `grep -rn BREACH src/ static/`
> пуст, `git diff -- src/` пуст.


## Манифест

| # | Мутация (файл) | Прогнанные сьюты | Кто поймал | Итог |
|---|---|---|---|---|
| 1 | Убрать обязательность `X-CSRF-Token`: при отсутствии заголовка подставлять cookie (`src/app/csrf.py:231-234`) | `tests/test_csrf.py`, `tests/test_static_gate.py` | `tests/test_static_gate.py::test_csp_on_csrf_403` (1 failed / 48 passed) | **caught** (косвенно) |
| 2 | Расширить `UNAUTHENTICATED_STATIC_PREFIXES` до `'/static/'` (`src/app/static_cache.py:93`) | `tests/test_static_gate.py`, `tests/test_unauthorized_access.py`, `tests/test_static_cache.py` | `test_static_gate.py::test_anon_non_boot_static_is_hidden[mediavault.js]`, `[admin.js]`, `::test_traversal_cannot_borrow_allowlisted_prefix`, `::test_anon_cannot_load_admin_build_chunks`, `::test_missing_manifest_falls_back_narrowly` (5 failed / 127 passed) | **caught** |
| 3 | Удалить `Content-Security-Policy` из `_SECURITY_HEADERS` (`src/app/__init__.py:344`) | `tests/test_static_gate.py`, `tests/test_csp_policy.py`, `tests/test_security_fixes.py` | `test_static_gate.py` — 9 красных (`test_csp_on_{html_page,json,static_file,api_404,html_404,redirect,bare_500}`, `test_csp_is_not_the_frame_ancestors_stub`, +1), `test_security_fixes.py::test_security_headers_on_page/api/static` | **caught** |
| 4 | Отдать `/metrics` без auth: `if False and not _authorized(request)` (`src/app/routes/metrics.py:97`) | `tests/test_metrics_endpoint.py`, `tests/test_static_gate.py`, `tests/test_security_fixes.py` | `tests/test_metrics_endpoint.py::test_metrics_without_auth_forbidden`, `::test_metrics_empty_token_without_cookie_forbidden`, `::test_metrics_wrong_bearer_token_forbidden`, `tests/test_static_gate.py::test_metrics_anon_not_served`, `::test_metrics_bad_bearer_not_served` (5 failed / 96 passed) | **caught** |
| 5 | `/api/browse`: `require_admin` → `require_auth` (`src/app/routes/media.py:355`) | `tests/test_security_fixes.py`, `tests/test_unauthorized_access.py`, `tests/test_permissions.py` | — (169 passed) | **SILENT** |
| 6 | `hasPerm` снова fail-open: `can()` при `state !== 'loaded'` возвращает `true` (`static/vue/src/shared/perms.ts:128`) | `ShellPerms.test.ts`, `security/unauthorized.test.ts` | `ShellPerms.test.ts::can() grants nothing while unknown`, `::the governed helpers all answer "no" while unknown`, `security/unauthorized.test.ts::an absent role is UNKNOWN and grants nothing`, `::returns false when no #app element` (4 failed / 29 passed) | **caught** |
| 7 | Отдавать `.html` из медиатеки как `text/html` (`src/app/services/media_serve.py:29-46`) | `tests/test_media_content_type_guard.py` | `::test_html_in_media_tree_is_an_attachment`, `::test_head_html_also_attachment` (2 failed / 16 passed) | **caught** |
| 8 | Убрать host allow-list для `?path=http…`: `_is_external_media_url_allowed` → `True` (`src/app/routes/media.py:101`) | `tests/test_media_content_type_guard.py`, `tests/test_security_fixes.py`, `tests/test_cdn_proxy.py` | `tests/test_media_content_type_guard.py::test_external_url_on_unknown_host_is_refused` (1 failed / 105 passed) | **caught** |
| 9 | Рендерить `post.url` в href без схемной проверки (`PostCard.vue::safeHttpUrl`) | `PostCardUrlGuard.test.ts`, `NewSearchView.test.ts` | `PostCardUrlGuard.test.ts::renders a javascript: URL as an inert #`, `::data:`, `::empty` (3 failed / 16 passed) | **caught** |
| 10 | Вернуть security-headers middleware внутрь: регистрация до metrics (`src/app/__init__.py:489` → до `:376`) | `tests/test_static_gate.py`, `tests/test_security_fixes.py` | `tests/test_static_gate.py::test_csp_on_csrf_403` — ровно та регрессия, для которой тест написан (1 failed / 101 passed) | **caught** |
| 11 (доп.) | `require_permission` разрешает всегда: `if False and not has_permission(...)` (`src/app/routes/admin.py:134`) | `tests/test_permissions.py`, `tests/test_admin_access_audit.py`, `tests/test_unauthorized_access.py`, `tests/test_security_fixes.py` | `tests/test_permissions.py::test_search_api_403_without_search_perm`, `::test_gui_search_page_403_without_search`, `::test_gui_index_page_403_without_view`, `::test_gui_gallery_page_403_without_view`, `::test_settings_gate_403_without_settings` (5 failed / 209 passed) | **caught** |
| 12 (доп.) | Сделать список CSRF-исключений префиксным: `or path.startswith('/api/auth/2fa/')` (`src/app/csrf.py:218`) | `tests/test_csrf.py`, `tests/test_auth_2fa.py`, `tests/test_static_gate.py`, `tests/test_auth_remediation.py` | — (78 passed) | **SILENT** |

### Что значит «косвенно» в строке 1

`tests/test_csrf.py` (19 тестов) остаётся **полностью зелёным** при удалении требования заголовка:
его отказы проверяют либо *отсутствие cookie* (`missing_cookie`), либо *неверный* заголовок, но
ни один — канонический случай «валидная cookie есть, заголовка нет». Поймал только
`test_csp_on_csrf_403`, и он про CSP. Гейт защищён, но **не своим сьютом**; если CSP-тест
когда-нибудь перепишут, дыра откроется молча. Не чинил в этом проходе сознательно (правило:
не дублировать уже поймавшее) — фиксирую как самый хрупкий из пойманных.

Строка 12 — обратная сторона того же класса: `test_exemption_list_is_path_exact` проверяет
**словарь** `EXEMPT_PATHS`, но не то, как middleware его применяет, поэтому префиксное сравнение
прошло мимо всех 78 тестов и сняло CSRF с `POST /api/auth/2fa/setup` (он ПИШЕТ `users.totp_secret`)
и `.../disable`.

## Добавленные гейты (для обоих SILENT)

Оба проверены дважды: красный под мутацией, зелёный на чистом дереве.

1. **`tests/test_security_fixes.py::test_browse_requires_admin_role`** (секция F-2).
   `user_client` (роль `user`) → `GET /api/browse` обязан вернуть **403**. Все существующие
   F-2-гейты (`test_browse_outside_root_forbidden` и родня) бегут либо как админ, либо через
   zero-user open-access, поэтому `require_admin` от `require_auth` отличить не могут. Это
   единственный гейт, который пинит **роль**, а не путь.
   Под мутацией: `FAILED ... - AssertionError`. На чистом дереве: passed.
2. **`tests/test_csrf.py::test_second_factor_siblings_are_not_exempt_by_prefix[setup|enable|disable]`**
   cookie выпускается предшествующим `GET /api/auth_status`, заголовок намеренно отсутствует →
   ожидается `403 {'error': 'csrf_failed'}`. Отказ CSRF идёт ДО auth, поэтому 401 здесь означает
   «запрос прошёл мимо CSRF». Под мутацией: 3 failed. На чистом дереве: 3 passed.
   Тест заодно пинит в собственном сьюте механику строки 1 (cookie без заголовка), но написан
   из-за строки 12.

## Декоративные тесты (не удалены, только зафиксированы)

Файлы, которые остались **полностью зелёными** под релевантной мутацией и чьи утверждения имеют
форму «счётчик вызовов» / «сырая строка»:

| Файл | Под какой мутацией зелёный | Что он на самом деле утверждает |
|---|---|---|
| `tests/test_csp_policy.py` (12 тестов) | #3 — заголовок CSP удалён полностью | Содержимое константы `CSP_POLICY` и байты шаблонов: `directives['img-src'] == "'self' https: data:"` и т.п. Ни один тест не проверяет, что заголовок **вообще попадает в ответ**. Полезен как источник истины политики, но гейтом эмиссии не является. |
| `static/vue/src/__tests__/NewSearchView.test.ts` | #9 — href рендерится без проверки схемы | Счётчики вызовов API (`expect(harness.postsCalls()).toHaveLength(n)`), параметры фильтров и наличие `[data-testid="nw-card"]`. Единственная проверка ссылки — `expect(link.attributes('href')).toBe(POSTS[0].url)` на **безопасном** http-URL; ни одного `javascript:`/`data:`-случая. |

Отдельно, вне таблицы: `tests/test_csrf.py` зелёный под **двумя** CSRF-мутациями (#1 и #12), но
его утверждения — коды ответов, а не счётчики/сырые строки, поэтому в «декоративные» он не
попадает. Это более серьёзная категория — см. «косвенно» выше.

## Воспроизведение

```bash
cp <file> /tmp/opencode/breach/<file>          # 1. копия
# 2. мутация (см. таблицу)
uv run pytest <узкие сьюты> -q --no-cov        # 3. прогон
cp /tmp/opencode/breach/<file> <file>          # 4. восстановление
sha256sum -c /tmp/opencode/breach/CLEAN.sha256 # 5. байт-в-байт
```

`--no-cov` здесь — диагностика, а не изменение `addopts`; CI по-прежнему гоняет coverage.

## Состояние на `6d8686c` (после прохода)

| Проверка | Результат |
|---|---|
| `uv run pytest` (12 затронутых файлов) | **377 passed**, 0 failed |
| `uv run ruff check tests/` | `All checks passed!` |
| `cd static/vue && bun run type-check` | exit 0 |
| `bunx vitest run src/__tests__/` | **155 files / 1908 passed / 1 failed (`ComicViewerSpread`) / 2 expected-fail** — дельта 0 к базовой линии |
| `grep -rn BREACH src/ static/vue/src/` | пусто |
| `git diff -- src/ static/vue/src/` | пусто (source не изменён) |

`tests/test_csrf.py` и `tests/test_security_fixes.py` — единственные изменённые тестовые файлы
(+1 параметризованный тест на 3 пути и +1 тест соответственно).

