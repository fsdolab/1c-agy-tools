import * as path from 'node:path';

/** Корневой каталог служебных файлов и рабочего состояния проекта (платформо-независимый). */
export const PROJECT_STATE_DIR = '.agt';

export const AGT_HOOKS_REL_PATH = `${PROJECT_STATE_DIR}/hooks.json`;
export const AGT_PIPELINES_REL_PATH = `${PROJECT_STATE_DIR}/pipelines.json`;
export const AGT_CHANGED_FILES_REL_PATH = `${PROJECT_STATE_DIR}/changed-files.txt`;
export const AGT_DEBUG_SNAPSHOT_REL_PATH = `${PROJECT_STATE_DIR}/debug-snapshot.json`;
export const AGT_INCREMENTAL_XML_REL_DIR = `${PROJECT_STATE_DIR}/incremental-xml`;
export const AGT_METADATA_INDEX_REL_DIR = `${PROJECT_STATE_DIR}/metadata-index`;
export const AGT_METADATA_INDEX_V1_REL_DIR = `${AGT_METADATA_INDEX_REL_DIR}/v1`;
export const AGT_INFOBASE_LINKS_REL_PATH = `${PROJECT_STATE_DIR}/infobase-links.json`;

const SCHEMAS_BASE_URL = 'https://raw.githubusercontent.com/fsdolab/1c-agy-tools/main/resources/schemas';
export const HOOKS_SCHEMA = `${SCHEMAS_BASE_URL}/hooks.schema.json`;
export const PIPELINES_SCHEMA = `${SCHEMAS_BASE_URL}/pipelines.schema.json`;

/** Собирает абсолютный путь внутри `<projectRoot>/.agt/...`. */
export function projectStatePath(projectRoot: string, ...segments: string[]): string {
	return path.join(projectRoot, PROJECT_STATE_DIR, ...segments);
}

/** Возвращает путь к файлу привязок информационных баз `<projectRoot>/.agt/infobase-links.json`. */
export function infobaseLinksFilePath(projectRoot: string): string {
	return projectStatePath(projectRoot, 'infobase-links.json');
}
