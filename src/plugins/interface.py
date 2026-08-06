"""BasePlugin — абстрактный базовый класс для плагинов MediaVault.

Каждый плагин должен:
1. Наследоваться от BasePlugin
2. Реализовать все абстрактные методы
3. Предоставить plugin.json с метаданными

## plugin.json schema

Стандартные поля файла plugin.json (читается PluginManager-ом при загрузке):

```json
{
    "name": "уникальный id плагина (идёт в search_sites)",
    "version": "semver",
    "author": "автор",
    "description": "описание",
    "search_sites": ["site_id_1", "site_id_2"],
    "download_folder": "ПапкаДляЗагрузок",
    "plugin_type": "both",              // "search" | "gallery" | "both"
    "gallery_type": "manga",            // "manga" | "single" (если plugin_type = gallery/both)
    "base_url": "https://example.com",
    "mirror": "https://mirror.example.com",
    "credential_fields": {              // что показывать на странице API Keys
        "username": { "type": "string", "title": "Логин", "default": "" },
        "password": { "type": "string", "title": "Пароль", "format": "password", "default": "" }
    },
    "min_app_version": "1.0.0"
}
```

### Поля

| Поле | Тип | Обязательное | Описание |
|------|-----|-------------|----------|
| `name` | string | да | Уникальный идентификатор плагина. Используется как id в search_sites. |
| `version` | string | да | Версия плагина в формате semver (x.y.z). |
| `author` | string | да | Имя автора плагина. |
| `description` | string | да | Краткое описание функциональности плагина. |
| `search_sites` | array[string] | да | Список site_id, которые плагин регистрирует. По ним плагин находится в search_sites. |
| `download_folder` | string | да | Имя папки для загрузок (создаётся внутри DownloadDir). |
| `plugin_type` | string | да | Тип плагина: `"search"` — только поиск, `"gallery"` — только галерея, `"both"` — и то и другое. |
| `gallery_type` | string | условно | Тип галереи: `"manga"` — многостраничная, `"single"` — одиночные файлы. Обязателен при plugin_type = gallery/both. |
| `base_url` | string | нет | Основной URL сайта для API-запросов. Используется для health-check (ping) плагина. |
| `mirror` | string | нет | Зеркало сайта. Используется как fallback URL для ping если base_url недоступен. |
| `credential_fields` | object | нет | Схема полей для ввода учетных данных на странице API Keys. Каждое поле — объект с параметрами: type, title, format, default. |
| `min_app_version` | string | нет | Минимальная версия MediaVault, с которой совместим плагин (semver). Если не указан — считается совместимым с любой. |
"""

from abc import ABC, abstractmethod

from fastapi import FastAPI


class BasePlugin(ABC):
    """Базовый интерфейс плагина для MediaVault.

    Плагин загружается PluginManager-ом при старте MediaVault.
    После загрузки вызывается initialize(app) для регистрации роутов.

    Подробнее о формате plugin.json см. модульную документацию (docstring модуля).
    """

    @abstractmethod
    def initialize(self, app: FastAPI) -> None:
        """Зарегистрировать роуты и инициализировать плагин.

        Вызывается PluginManager-ом после загрузки плагина.
        В этом методе плагин добавляет свои эндпоинты к FastAPI приложению.

        Args:
            app: FastAPI приложение MediaVault.
        """
        ...

    @abstractmethod
    def get_metadata(self) -> dict:
        """Вернуть метаданные плагина.

        Returns:
            dict с ключами: name, version, author, description, icon (опционально)
        """
        ...

    @abstractmethod
    def get_settings_schema(self) -> dict:
        """Вернуть JSON Schema настроек плагина.

        Используется для генерации формы настроек на /admin.

        Returns:
            JSON Schema dict (см. https://json-schema.org/)
        """
        ...

    # ─── API методы (рекомендуемые, но опциональные) ───

    def search(self, query: str, page: int = 1, **kwargs) -> dict:
        """Поиск контента.

        Args:
            query: Поисковый запрос.
            page: Номер страницы.

        Returns:
            dict с результатами поиска.
        """
        raise NotImplementedError

    def get_details(self, id_or_url: str) -> dict:
        """Получить детальную информацию.

        Args:
            id_or_url: ID или URL контента.

        Returns:
            dict с деталями.
        """
        raise NotImplementedError

    def download(self, id_or_url: str) -> dict:
        """Получить ссылки/данные для скачивания.

        Args:
            id_or_url: ID или URL контента.

        Returns:
            dict с данными для скачивания.
        """
        raise NotImplementedError

    # ─── Gallery методы (рекомендуемые, но опциональные) ───

    def get_pages(self, id_or_url: str) -> list[dict]:
        """Получить список страниц/файлов для галерейного просмотра.

        Args:
            id_or_url: ID или URL контента.

        Returns:
            list[dict] с ключами: page_number, image_url, width (опционально), height (опционально).
        """
        raise NotImplementedError

    def get_gallery_type(self) -> str:
        """Тип галереи: "manga" (многостраничная) или "single" (одиночные файлы).

        Returns:
            str: "manga" или "single".
        """
        return "manga"
