# Аккаунты и роли

MediaVault — локальное приложение, но у него есть система пользователей.

## Вход

- При первом запуске база пуста — **первый созданный пользователь становится admin**
- Вход по паролю (Werkzeug `generate_password_hash` / `check_password_hash`)
- Страница входа: `/login`
- API: `/api/login`, `/api/logout`, `/api/auth_status`, `/api/set_password`

## Роли

| Роль | Права |
|---|---|
| **admin** | Всё: сканирование, теги, комиксы, поиск контента, настройки, пользователи, плагины |
| **user** | Только просмотр: галерея, лайтбокс, комиксы, теги (чтение) |

Проверка прав на бэкенде:

```python
from src.app.auth import require_auth, require_admin

@app.get("/api/...")
async def endpoint(user = Depends(require_admin)):
    ...
```

## Управление пользователями (admin)

- Создание/удаление — в [админке](admin.md) (`/api/admin/access`)
- Смена пароля — `/api/set_password`
- Роль назначается при создании

## Сессия

- Сессия хранится в cookies (FastAPI + Starlette session)
- Время жизни и безопасность — стандартные настройки Starlette

---

**Смотри также:** [Админка](admin.md).
