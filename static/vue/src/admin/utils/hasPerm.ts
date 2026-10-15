/**
 * Re-export: каноника переехала в shared/ (cross-bundle импорты запрещены —
 * сборки независимы, общий код живёт в src/shared/).
 * Все существующие импортёры (AccessView и др.) работают без изменений.
 */
export * from '@/shared/perms'
