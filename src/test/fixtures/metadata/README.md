# Фикстуры дерева метаданных

Фикстуры JSON дерева метаданных проектов для `src/test/metadata/metadataTreeView.test.ts`,
чтобы дерево строилось из канонического DTO.

## unsupported-extension-tree.json

Проект с основной конфигурацией 2.20, поддерживаемым расширением `New`
и неподдерживаемым расширением `Old` формата 2.9 (`schemaSupported: false`, пустой `groups`).

`projectRoot` заменён на `fixture://unsupported-extension`, чтобы фикстура не зависела от машины.
