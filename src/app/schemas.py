"""Pydantic response contracts (P4 freeze).

Each model mirrors its handler's CURRENT shape exactly — extra keys are
stripped by FastAPI, missing keys would 500, so every non-guaranteed field
is Optional-with-default. Forms never change here; only lock.
"""

from pydantic import BaseModel, Field


class GalleryFile(BaseModel):
    path: str
    name: str
    tags: str = ''
    type: str | None = None
    width: int | None = None
    height: int | None = None
    mtime: int | None = None
    source_site: str | None = None
    rating: str | None = None
    # `files.content_kind` — `art | real | comic | unknown`, or None when the
    # row was never classified (see `alembic/versions/a83f5d1c9e70`). Separate
    # from `content_class` on purpose: that column carries a different vocabulary.
    content_kind: str | None = None
    fetched: bool = False


class GalleryResponse(BaseModel):
    files: list[GalleryFile] = []
    categories: dict[str, str] = {}
    total: int = 0
    pages: int | None = None
    page: int | None = None
    per_page: int | None = None
    media_dir_set: bool = False
    folder_counts: dict[str, int] = {}
    current_folder: str | None = None
    site_counts: dict[str, int] = {}
    current_site: str | None = None


class PickFolderResponse(BaseModel):
    path: str | None = None


class DirEntry(BaseModel):
    name: str = ''
    path: str = ''
    rel_path: str = ''
    is_dir: bool = False
    mtime: int = 0


class BrowseResponse(BaseModel):
    path: str | None = None
    parent: str | None = None
    entries: list[DirEntry] = []


class FileInfoResponse(BaseModel):
    size: str = ''
    dimensions: str | None = None
    db_tags: str = ''
    tag_categories: dict[str, str] = {}


class FetchFileResponse(BaseModel):
    r34: list = []
    r34_image: str = ''
    r34_preview: str = ''
    r34_tag_info: dict = {}
    dan: list = []
    dan_general: list = []
    dan_artist: list = []
    dan_character: list = []
    dan_copyright: list = []
    dan_meta: list = []
    dan_image: str = ''
    dan_preview: str = ''
    db_tags: str = ''
    tag_categories: dict = {}
    md5: str = ''


class ComicSearchHit(BaseModel):
    id: int = 0
    title: str = ''
    cover: str | None = None
    created_at: str | int | None = None


class ComicListItem(BaseModel):
    id: int = 0
    title: str = ''
    cover: str | None = None
    created_at: str | int | None = None
    source: str = ''
    page_count: int = 0
    # Derived on read from `comics.tags` + `comics.source` (no migration):
    # `russian` | `english` | `other`. See services/comic_language.py.
    language: str = ''


class ComicAddResult(BaseModel):
    id: int = 0
    title: str = ''


class OkResult(BaseModel):
    ok: bool = True


class ComicPage(BaseModel):
    page_number: int = 0
    path: str = ''


class ComicGetResult(BaseModel):
    id: int = 0
    title: str = ''
    cover: str | None = None
    pages: list[ComicPage] = []


class ComicSplitResult(BaseModel):
    ok: bool = True
    first_id: int = 0
    second_id: int = 0
    title: str = ''
    moved: int = 0


class ComicMergeResult(BaseModel):
    ok: bool = True
    id: int = 0
    title: str = ''
    page_count: int = 0


class TagUntagResult(BaseModel):
    ok: bool = True
    tag: str = ''


class SetTagsResult(BaseModel):
    ok: bool = True
    tags: str = ""


class MetadataExportResult(BaseModel):
    ok: bool = True
    path: str | None = None
    metadata: dict | None = None


class MetadataImportResult(BaseModel):
    ok: bool = True
    message: str = ''
    title: str = ''


class UploadResult(BaseModel):
    path: str = ''
    name: str = ''


class LibraryUploadResult(BaseModel):
    """One file added to the media library (`POST /api/admin/upload`).

    `path` is RELATIVE to `media_dir`, because that is the key every other
    endpoint (`/api/media`, `/api/fileinfo`, `/api/save_file`) takes. The
    dimensions come back so the upload modal can size its preview before the
    thumbnail cache exists for the new file.
    """
    path: str = ''
    name: str = ''
    folder: str = ''
    type: str = 'image'
    size: int = 0
    width: int = 0
    height: int = 0


class TagsMutateResult(BaseModel):
    ok: bool = True
    tags: str = ''


class AuthStatusResponse(BaseModel):
    authenticated: bool = False
    password_set: bool = False
    username: str | None = None
    role: str | None = None
    permissions: dict | list | None = None


class LoginResponse(BaseModel):
    ok: bool = True
    twofa: bool | None = None


class RecoveryCodesResponse(BaseModel):
    ok: bool = True
    recovery_codes: list[str] = []


class TwoFAStatusResponse(BaseModel):
    enabled: bool = False


class TwoFASetupResponse(BaseModel):
    secret: str = ''
    otpauth_url: str = ''
    qr_svg: str = ''


class RolePresetsResponse(BaseModel):
    presets: dict = {}


class AdminUser(BaseModel):
    id: int = 0
    username: str = ''
    role: str = ''
    permissions: str | None = None
    created_at: str = ''


class AdminUsersResponse(BaseModel):
    users: list[AdminUser] = []


class ScanLaunchResponse(BaseModel):
    ok: bool = True
    async_: bool = Field(default=False, alias='async')
    skipped: str | None = None


class ScanStatusResponse(BaseModel):
    scan_in_progress: bool = False


class RecentFile(BaseModel):
    id: int = 0
    filename: str = ''
    path: str = ''
    filetype: str = ''
    file_mtime: str = ''
    width: int = 0
    height: int = 0
    added_at: str = ''


class DateCount(BaseModel):
    date: str = ''
    count: int = 0


class DashboardResponse(BaseModel):
    files_total: int = 0
    comics_total: int = 0
    db_size: str = ''
    tagged: int = 0
    auto_tagged: int = 0
    untagged: int = 0
    files_by_type: dict[str, int] = {}
    sources: dict[str, int] = {}
    by_date: list[DateCount] = []
    recent_activity: list[RecentFile] = []


class SettingsUpdateResult(BaseModel):
    ok: bool = True
    scan_needed: bool = False


class CredentialStatusResponse(BaseModel):
    active: str = ""
    available: list[str] = []


class CredentialBackendResponse(BaseModel):
    ok: bool = True
    current: str = ''


class FilesWithoutTagsResponse(BaseModel):
    ok: bool = True
    files: list = []


class FindOriginalsResponse(BaseModel):
    ok: bool = True
    task_id: str = ''


class AutoStatusEntry(BaseModel):
    status: str = ''


class PopularTag(BaseModel):
    name: str = ''
    count: int = 0


class PopularTagsResponse(BaseModel):
    tags: list[PopularTag] = []


class CategoryInfo(BaseModel):
    name: str = ''
    color: str = ''


class CategoriesResponse(BaseModel):
    categories: list[CategoryInfo] = []
    members: dict = {}
    cat_colors: dict[str, str] = {}
    cat_map: dict[str, str] = {}


class SaveFileResult(BaseModel):
    ok: bool = True
    tags: str = ''


class SaveAllResult(BaseModel):
    results: list = []
    saved: int = 0
    total: int = 0


class AutoScannedPathsResponse(BaseModel):
    paths: list[str] = []


class DownloadContentResult(BaseModel):
    path: str = ''
    exists: bool = False
    tags_saved: bool = False


class CheckMangaDirResponse(BaseModel):
    exists: bool = False
    dir: str = ''
    comics: list | None = None


class DownloadMangaResult(BaseModel):
    ok: bool = True
    count: int = 0
    errors: int = 0
    dir: str = ''
    comics_id: int | None = None


class TaskIdResponse(BaseModel):
    task_id: str = ''


class TaskStatusResponse(BaseModel):
    type: str = ''
    status: str = ''
    progress: int = 0
    total: int = 0
    errors: int = 0
    message: str = ''
    result: dict | None = None


class MountCheckResponse(BaseModel):
    mounted: bool = False
    empty: bool = True
    message: str | None = None


class ImportDbResult(BaseModel):
    ok: bool = True
    backup: str = ''


class CacheBusterResult(BaseModel):
    ok: bool = True
    cache_buster: int = 0


class DeduplicateResult(BaseModel):
    ok: bool = True
    removed: int = 0


class RehashResult(BaseModel):
    ok: bool = True
    total: int = 0


class DupFile(BaseModel):
    path: str = ''
    name: str = ''
    size: int = 0
    # Dimensions as stored in `files`; 0/0 is normal (the column default, and
    # what `get_image_dimensions` returns when PIL cannot read the file). The
    # duplicates modal needs them because the served thumbnail is centre-cropped
    # to 21:9 outside [0.4286, 2.3333] — the box it renders must come from the
    # payload, not from the picture it happens to receive.
    width: int = 0
    height: int = 0
    type: str | None = None
    folder_type: str | None = None
    tags: str | None = None
    is_sample: bool = False
    keeper: bool = False


class DupGroup(BaseModel):
    key: str = ''
    files: list[DupFile] = []
    type: str = ''


class FindDuplicatesResult(BaseModel):
    ok: bool = True
    groups: list[DupGroup] = []
    total: int = 0
    computed: int = 0


class RemoveDuplicatesResult(BaseModel):
    ok: bool = True
    removed: int = 0


class PointsResponse(BaseModel):
    points: list = []


class SourceInfo(BaseModel):
    id: str = ''
    name: str = ''
    type: str = ''
    capabilities: list[str] = []
    mirror_url: str | None = None


class SourcesResponse(BaseModel):
    sources: list[SourceInfo] = []


class VaultStatusResponse(BaseModel):
    state: str = 'locked'
    mounted: bool = False
    cli_available: bool = False
    vault_configured: bool = False
    idle_seconds_left: int | None = None


class VaultUnlockResult(BaseModel):
    ok: bool = True
    state: str = ''


class VaultLockResult(BaseModel):
    ok: bool = True
    state: str = ''
