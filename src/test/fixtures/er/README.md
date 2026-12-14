# ER-фикстуры

Реальные подграфы метаданных, снятые с типовых
конфигураций. Используются в `src/test/metadata/er.test.ts` для тестов фильтров и
экспортёров без синтетических литералов в коде тестов.

## ssl31-anketirovanie.json

Подграф вокруг подсистемы `_ДемоАнкетирование` из SSL3.1 (1-hop соседей):
24 узла, 48 рёбер, ~26 KB. Покрывает виды связей `subsystemMembership`,
`subsystemNesting`, `catalogOwners`, `typeComposite`, `valueType`,
`roleObjectRights`, `functionalOptionLocation`, `functionalOptionAffected`.

`projectRoot` намеренно заменён на `fixture://ssl_3_1`, чтобы фикстура была
переносимой между машинами.

### Формат фикстуры

Зафиксированный снимок подграфа метаданных (24 узла, 48 рёбер) из конфигурации SSL3.1.
При обновлении ER-модели проверяй актуальность ключей и связей в `erFilters.ts`.
