/**
 * Утилиты для получения названий и заголовков команд
 * Используется для единообразного отображения команд в интерфейсе
 */

export interface CommandNameAndTitle {
	id: string;
	name: string;
	title: string;
}

/**
 * Получить название и заголовок для команды инициализации проекта (packagedef)
 */
export function getInitializePackagedefCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.initializePackagedef',
		name: 'Инициализировать проект',
		title: 'Инициализировать проект'
	};
}

/**
 * Получить название и заголовок для команды инициализации структуры проекта
 */
export function getInitializeProjectStructureCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.initializeProjectStructure',
		name: 'Инициализировать структуру проекта',
		title: 'Инициализировать структуру проекта'
	};
}

/**
 * Получить название и заголовок для команды запуска Предприятия
 */
export function getRunEnterpriseCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.run.enterprise',
		name: '1С:Предприятие',
		title: 'Запустить Предприятие'
	};
}

/**
 * Получить название и заголовок для команды запуска Конфигуратора
 */
export function getRunDesignerCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.run.designer',
		name: 'Конфигуратор',
		title: 'Запустить Конфигуратор'
	};
}

/**
 * Получить название и заголовок для команды конвертации исходного кода
 */
export function getConvertSourcesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.convert',
		name: 'Конвертировать исходный код',
		title: 'Конвертировать исходный код'
	};
}

/**
 * Получить название и заголовок для команды конвертации исходного кода расширения
 */
export function getConvertExtensionSourcesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.convert',
		name: 'Конвертировать исходный код расширения',
		title: 'Конвертировать исходный код расширения'
	};
}

/** Названия команд 1С:EDT. */
export function getEdtImportCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.import', name: 'Импортировать в проект EDT', title: 'Импортировать в проект EDT' };
}

export function getEdtExportCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.export', name: 'Выгрузить проект EDT в XML', title: 'Выгрузить проект EDT в XML' };
}

export function getEdtValidateCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.validate', name: 'Проверить проект EDT', title: 'Проверить проект EDT' };
}

export function getEdtFormatCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.formatModules', name: 'Форматировать модули', title: 'Форматировать модули' };
}

export function getEdtSortCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.sortProject', name: 'Сортировать объекты', title: 'Сортировать объекты' };
}

export function getEdtProjectInfoCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.projectInfo', name: 'Сведения о проекте EDT', title: 'Сведения о проекте EDT' };
}

export function getRunEdtCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.run.edt', name: 'EDT', title: 'Запустить EDT' };
}

/**
 * Получить название и заголовок для команды Vanessa тестов
 */
export function getVanessaTestsCommandName(mode: 'normal' | 'currentFile' = 'normal'): CommandNameAndTitle {
	if (mode === 'currentFile') {
		return {
			id: '1c-agy-tools.test.vanessa',
			name: 'Vanessa тесты (текущий файл)',
			title: 'Запустить текущий feature'
		};
	}
	return {
		id: '1c-agy-tools.test.vanessa',
		name: 'Vanessa тесты',
		title: 'Vanessa тесты'
	};
}

/**
 * Получить название и заголовок для команды отчёта Allure
 */
export function getAllureReportCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.allure',
		name: 'Отчёт Allure',
		title: 'Отчёт Allure'
	};
}

/**
 * Получить название и заголовок для команды YAxUnit тестов
 */
export function getYAxUnitTestsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.yaxunit',
		name: 'YAxUnit тесты',
		title: 'YAxUnit тесты'
	};
}

/**
 * Получить название и заголовок для команды открытия редактора пайплайнов
 */
export function getOpenPipelineEditorCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.pipelines.openEditor',
		name: 'Открыть редактор пайплайнов',
		title: 'Открыть редактор'
	};
}

/**
 * Получить название и заголовок для команды открытия редактора хуков
 */
export function getOpenHooksEditorCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.hooks.openEditor',
		name: 'Открыть редактор хуков',
		title: 'Открыть редактор'
	};
}
