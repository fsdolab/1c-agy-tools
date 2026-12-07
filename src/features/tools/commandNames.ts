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
 * Получить название и заголовок для команды создания пустой информационной базы
 */
export function getCreateEmptyInfobaseCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.create',
		name: 'Создать пустую ИБ',
		title: 'Создать пустую ИБ'
	};
}

/**
 * Получить название и заголовок для команды обновления конфигурации в ИБ (vrunner updatedb).
 *
 * Применяет изменения основной конфигурации к БД информационной базы. Не затрагивает расширения —
 * для них есть отдельная команда «Обновить расширения в ИБ» (vrunner updateext).
 */
export function getUpdateConfigurationInInfobaseCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.updateDb',
		name: 'Обновить конфигурацию в ИБ',
		title: 'Обновить конфигурацию в ИБ'
	};
}

/**
 * Получить название и заголовок для команды обновления расширений в ИБ (vrunner updateext по всем).
 *
 * Применяет изменения каждого расширения из src/cfe/<имя> к БД информационной базы.
 */
export function getUpdateExtensionsInInfobaseCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.updateDb',
		name: 'Обновить расширения в ИБ',
		title: 'Обновить расширения в ИБ'
	};
}

/**
 * Получить название и заголовок для команды загрузки конфигурации из *.cf
 */
export function getLoadConfigurationFromCfCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.loadFile',
		name: 'Загрузка конфигурации из CF',
		title: 'Загрузить конфигурацию из 1Cv8.cf'
	};
}

/**
 * Получить название и заголовок для команды загрузки расширений
 */
export function getLoadExtensionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.load',
		name: 'Загрузить расширения из исходного кода',
		title: 'Загрузить расширения из исходного кода'
	};
}

/**
 * Получить название и заголовок для команды обновления базы данных
 */
export function getUpdateDatabaseCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.runUpdateHandlers',
		name: 'Выполнить обработчики обновления',
		title: 'Выполнить обработчики обновления'
	};
}

/**
 * Получить название и заголовок для команды блокировки внешних ресурсов
 */
export function getBlockExternalResourcesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.blockExternalResources',
		name: 'Запретить работу с внешними ресурсами',
		title: 'Запретить работу с внешними ресурсами'
	};
}

/**
 * Получить название и заголовок для команды инициализации данных
 */
export function getInitializeCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.initialize',
		name: 'Инициализировать данные',
		title: 'Инициализировать данные'
	};
}

/**
 * Получить название и заголовок для команды выгрузки информационной базы в dt
 */
export function getDumpInfobaseToDtCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.dumpDt',
		name: 'Выгрузить в dt',
		title: 'Выгрузить в dt'
	};
}

/**
 * Получить название и заголовок для команды загрузки информационной базы из dt
 */
export function getLoadInfobaseFromDtCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.infobase.restoreDt',
		name: 'Загрузить из dt',
		title: 'Загрузить из dt'
	};
}

/**
 * Получить название и заголовок для команды установки зависимостей
 */
export function getInstallDependenciesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.install',
		name: 'Установить зависимости',
		title: 'Установить зависимости'
	};
}

/**
 * Получить название и заголовок для команды удаления зависимостей
 */
export function getRemoveDependenciesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.remove',
		name: 'Удалить зависимости',
		title: 'Удалить зависимости'
	};
}

/**
 * Проверка версий зависимостей проекта OneScript.
 */
export function getCheckDependenciesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.check',
		name: 'Проверить версии',
		title: 'Проверить версии'
	};
}

/**
 * Диагностика зависимостей.
 */
export function getDiagnoseDependenciesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.doctor',
		name: 'Диагностика зависимостей',
		title: 'Диагностика зависимостей'
	};
}

/**
 * Запись более новых версий зависимостей в packagedef.
 */
export function getUpgradeDependenciesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.upgrade',
		name: 'Обновить версии',
		title: 'Обновить версии'
	};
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
 * Получить название и заголовок для команды установки OPM
 */
export function getUpdateOpmCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.updateOpm',
		name: 'Обновить пакетный менеджер',
		title: 'Обновить пакетный менеджер'
	};
}

/**
 * Получить название и заголовок для команды установки OneScript
 */
export function getInstallOneScriptCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.installOscript',
		name: 'Установить OneScript',
		title: 'Установить OneScript'
	};
}

/**
 * Получить название и заголовок для команды сборки пакета OneScript (opm build)
 */
export function getBuildPackageCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.package.build',
		name: 'Собрать пакет',
		title: 'Собрать пакет'
	};
}

/**
 * Получить название и заголовок для команды установки собранного пакета OneScript (opm install -f)
 */
export function getInstallPackageCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.package.install',
		name: 'Установить пакет',
		title: 'Установить пакет'
	};
}

/**
 * Получить название и заголовок для команды публикации пакета OneScript (opm push)
 */
export function getPushPackageCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.package.push',
		name: 'Опубликовать пакет',
		title: 'Опубликовать пакет'
	};
}

/**
 * Получить название и заголовок для команды настройки Git
 */
export function getSetupGitCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.setupGit',
		name: 'Настроить Git',
		title: 'Настроить Git'
	};
}

/**
 * Получить название и заголовок для команды сборки конфигурации
 */
export function getBuildConfigurationCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.compile',
		name: 'Собрать конфигурацию',
		title: 'Собрать конфигурацию'
	};
}

/**
 * Получить название и заголовок для команды сборки внешних обработок
 */
export function getBuildExternalProcessorCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.compileProcessor',
		name: 'Собрать обработки',
		title: 'Собрать обработки'
	};
}

/**
 * Получить название и заголовок для команды сборки внешних отчётов
 */
export function getBuildExternalReportCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.compileReport',
		name: 'Собрать отчёты',
		title: 'Собрать отчёты'
	};
}

/**
 * Получить название и заголовок для команды разбора конфигурации
 */
export function getDecompileConfigurationCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.decompile',
		name: 'Разобрать конфигурацию',
		title: 'Разобрать конфигурацию'
	};
}

/**
 * Получить название и заголовок для команды разбора внешних обработок
 */
export function getDecompileExternalProcessorCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.decompileProcessor',
		name: 'Разобрать обработки',
		title: 'Разобрать обработки'
	};
}

/**
 * Получить название и заголовок для команды разбора внешних отчётов
 */
export function getDecompileExternalReportCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.decompileReport',
		name: 'Разобрать отчёты',
		title: 'Разобрать отчёты'
	};
}

/**
 * Получить название и заголовок для команды очистки кэша
 */
export function getClearCacheCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.clearCache',
		name: 'Удалить кэш',
		title: 'Удалить кэш'
	};
}

/**
 * Получить название и заголовок для команды разбора расширения
 */
export function getDecompileExtensionCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.decompile',
		name: 'Разобрать расширения',
		title: 'Разобрать расширения'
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
 * Получить название и заголовок для команды XUnit тестов
 */
export function getXUnitTestsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.xunit',
		name: 'XUnit тесты',
		title: 'XUnit тесты'
	};
}

/**
 * Получить название и заголовок для команды синтаксического контроля
 */
export function getSyntaxCheckCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.syntaxCheck.run',
		name: 'Синтаксический контроль',
		title: 'Синтаксический контроль'
	};
}

/**
 * Получить название и заголовок для команды проверки проекта EDT
 */
export function getValidateEdtCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.validateEdt',
		name: 'Проверить проект EDT',
		title: 'Проверить проект EDT'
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
 * Получить название и заголовок для команды мутационного тестирования
 */
export function getMutationTestingCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.mutatos',
		name: 'Мутационное тестирование',
		title: 'Мутационное тестирование'
	};
}

/**
 * Получить название и заголовок для команды прогона тестов OneScript (OneUnit или 1testrunner)
 */
export function getOneScriptTestsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.onescript',
		name: 'OneScript тесты',
		title: 'OneScript тесты'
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
 * Получить название и заголовок для команды сборки unit-тестов
 */
export function getBuildTestEpfCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.compileEpf',
		name: 'Собрать unit-тесты',
		title: 'Собрать unit-тесты'
	};
}

/**
 * Получить название и заголовок для команды разборки unit-тестов
 */
export function getDecompileTestEpfCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.decompileEpf',
		name: 'Разобрать unit-тесты',
		title: 'Разобрать unit-тесты'
	};
}

// ============================================================================
// Команды для работы с конфигурацией
// ============================================================================

/**
 * Получить название и заголовок для команды загрузки конфигурации из src/cf.
 *
 * `load` — загрузка в существующую ИБ, `init` — загрузка в пустую.
 */
export function getLoadConfigurationFromSrcCommandName(
	mode: 'init' | 'load' = 'load'
): CommandNameAndTitle {
	if (mode === 'init') {
		return {
			id: '1c-agy-tools.infobase.initFromSrc',
			name: 'Инициализация конфигурации',
			title: 'Инициализировать конфигурацию из исходного кода'
		};
	}
	return {
		id: '1c-agy-tools.cf.load',
		name: 'Загрузить конфигурацию из исходного кода',
		title: 'Загрузить конфигурацию из исходного кода'
	};
}

/**
 * Получить название и заголовок для команды выгрузки конфигурации в src/cf
 */
export function getDumpConfigurationToSrcCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.dump',
		name: 'Выгрузить конфигурацию в исходный код',
		title: 'Выгрузить конфигурацию в исходный код'
	};
}

/**
 * Получить название и заголовок для команды инкрементальной выгрузки конфигурации в src/cf (только изменения)
 */
export function getDumpConfigurationIncrementToSrcCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.dumpIncrement',
		name: 'Выгрузить изменения в исходный код',
		title: 'Выгрузить изменения в исходный код'
	};
}

/**
 * Получить название и заголовок для команды выгрузки конфигурации в 1Cv8.cf
 */
export function getDumpConfigurationToCfCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.unload',
		name: 'Выгрузить конфигурацию в 1Cv8.cf',
		title: 'Выгрузить конфигурацию в 1Cv8.cf'
	};
}

/**
 * Получить название и заголовок для команды выгрузки файла поставки в 1Cv8dist.cf
 */
export function getDumpConfigurationToDistCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.makeDist',
		name: 'Выгрузить в 1Cv8dist.cf',
		title: 'Выгрузить в 1Cv8dist.cf'
	};
}

/**
 * Получить название и заголовок для команды инкрементальной загрузки конфигурации из src/cf (git diff)
 */
export function getLoadConfigurationIncrementFromSrcCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.loadIncrement',
		name: 'Загрузить изменения (git diff)',
		title: 'Загрузить изменения (git diff)'
	};
}

/**
 * Получить название и заголовок для команды загрузки объектов конфигурации из файлов по списку в objlist.txt
 */
export function getLoadConfigurationFromFilesByListCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.loadByList',
		name: 'Загрузить из objlist.txt',
		title: 'Загрузить из objlist.txt'
	};
}

// ============================================================================
// Команды для работы с расширениями
// ============================================================================

/**
 * Получить название и заголовок для команды создания каталогов расширений из информационной базы
 */
export function getInitializeExtensionsFromIbCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.initializeFromIb',
		name: 'Инициализировать расширения из ИБ',
		title: 'Инициализировать расширения из ИБ'
	};
}

/**
 * Получить название и заголовок для команды загрузки расширений из src/cfe
 */
export function getLoadExtensionFromSrcCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.load',
		name: 'Загрузить расширения из исходного кода',
		title: 'Загрузить расширения из исходного кода'
	};
}

/**
 * Получить название и заголовок для команды частичной загрузки расширения из списка в objlist.txt
 */
export function getLoadExtensionFromFilesByListCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.loadByList',
		name: 'Загрузить из objlist.txt',
		title: 'Загрузить из objlist.txt'
	};
}

/**
 * Получить название и заголовок для команды загрузки расширения из *.cfe
 */
export function getLoadExtensionFromCfeCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.loadFile',
		name: 'Загрузить расширения из *.cfe',
		title: 'Загрузить расширения из *.cfe'
	};
}

/**
 * Получить название и заголовок для команды выгрузки расширений в src/cfe
 */
export function getDumpExtensionToSrcCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.dump',
		name: 'Выгрузить расширения в исходный код',
		title: 'Выгрузить расширения в исходный код'
	};
}

/**
 * Получить название и заголовок для команды выгрузки расширения в *.cfe
 */
export function getDumpExtensionToCfeCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.unload',
		name: 'Выгрузить расширения в *.cfe',
		title: 'Выгрузить расширения в *.cfe'
	};
}

/**
 * Получить название и заголовок для команды сборки расширения
 */
export function getBuildExtensionCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.compile',
		name: 'Собрать расширение',
		title: 'Собрать расширение'
	};
}

// ============================================================================
// Команды релиза (установка версий)
// ============================================================================

/**
 * Получить название и заголовок для команды установки версии конфигурации
 */
export function getSetVersionConfigurationCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.setVersion',
		name: 'Конфигурацию',
		title: 'Установить версию'
	};
}

/**
 * Получить название и заголовок для команды установки версии расширениям
 */
export function getSetVersionExtensionCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.setVersion',
		name: 'Расширение',
		title: 'Установить версию'
	};
}

/**
 * Получить название и заголовок для команды установки версии внешнему отчёту
 * @param reportName - Имя отчёта для отображения
 */
export function getSetVersionReportCommandName(reportName: string): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.setVersionReport',
		name: reportName,
		title: reportName
	};
}

/**
 * Получить название и заголовок для команды установки версии внешней обработке
 * @param processorName - Имя обработки для отображения
 */
export function getSetVersionProcessorCommandName(processorName: string): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.epf.setVersionProcessor',
		name: processorName,
		title: processorName
	};
}

// ============================================================================
// Команды поддержки конфигурации (designer --additional)
// ============================================================================

/**
 * Получить название и заголовок для команды обновления конфигурации на поддержке (UpdateCfg)
 */
export function getUpdateCfgSupportCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.support.updateCfg',
		name: 'Загрузить из cf/cfu',
		title: 'Загрузить из cf/cfu'
	};
}

/**
 * Получить название и заголовок для команды снятия конфигурации с поддержки
 */
export function getDisableCfgSupportCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.support.disableCfgSupport',
		name: 'Снять с поддержки',
		title: 'Снять'
	};
}

/**
 * Получить название и заголовок для команды создания файла списка шаблонов конфигураций
 */
export function getCreateTemplateListFileCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.support.createTemplateListFile',
		name: 'Создать файл списка шаблонов',
		title: 'Создать файл списка шаблонов'
	};
}

/**
 * Получить название и заголовок для команды создания файла описания комплекта поставки (edf) по шаблону
 */
export function getCreateDeliveryDescriptionFileCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.support.createDeliveryDescriptionFile',
		name: 'Создать файл описания шаблона поставки',
		title: 'Создать файл описания шаблона'
	};
}

/**
 * Получить название и заголовок для команды создания комплекта поставки (/CreateDistributivePackage)
 */
export function getCreateDistributivePackageCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.support.createDistributivePackage',
		name: 'Создать комплект',
		title: 'Создать комплект'
	};
}

/**
 * Получить название и заголовок для команды создания файлов поставки и обновления (cf/cfu)
 */
export function getCreateDistributionFilesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.support.createDistributionFiles',
		name: 'Создать файлы поставки и обновления (cf/cfu)',
		title: 'Создать файлы поставки и обновления (cf/cfu)'
	};
}

// ============================================================================
// Команды сеансов информационной базы
// ============================================================================

/**
 * Получить название и заголовок для команды запрета начала сеансов
 */
export function getLockSessionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.lock',
		name: 'Запретить начало сеансов',
		title: 'Запретить начало сеансов'
	};
}

/**
 * Получить название и заголовок для команды снятия запрета начала сеансов
 */
export function getUnlockSessionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.unlock',
		name: 'Разрешить начало сеансов',
		title: 'Разрешить начало сеансов'
	};
}

/**
 * Получить название и заголовок для команды завершения сеансов
 */
export function getKillSessionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.kill',
		name: 'Завершить сеансы',
		title: 'Завершить сеансы'
	};
}

/**
 * Получить название и заголовок для команды проверки отсутствия сеансов
 */
export function getCheckSessionsClosedCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.checkClosed',
		name: 'Проверить отсутствие сеансов',
		title: 'Проверить отсутствие сеансов'
	};
}

/**
 * Получить название и заголовок для команды загрузки тестовых расширений
 */
export function getLoadTestExtensionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.loadExtensions',
		name: 'Загрузить тестовые расширения',
		title: 'Загрузить тестовые расширения'
	};
}

/**
 * Получить название и заголовок для команды сборки тестовых расширений
 */
export function getBuildTestExtensionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.compileExtensions',
		name: 'Собрать тестовые расширения',
		title: 'Собрать тестовые расширения'
	};
}

/**
 * Получить название и заголовок для команды выгрузки тестовых расширений
 */
export function getDumpTestExtensionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.dumpExtensions',
		name: 'Выгрузить тестовые расширения',
		title: 'Выгрузить тестовые расширения'
	};
}

/**
 * Получить название и заголовок для команды добавления YAxUnit
 */
export function getAddYaxunitCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.addYaxunit',
		name: 'Добавить YAxUnit',
		title: 'Добавить YAxUnit'
	};
}

/**
 * Получить название и заголовок для команды разборки тестовых расширений
 */
export function getDecompileTestExtensionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.decompileExtensions',
		name: 'Разобрать тестовые расширения',
		title: 'Разобрать тестовые расширения'
	};
}

/**
 * Получить название и заголовок для команды списка сеансов
 */
export function getListSessionsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.list',
		name: 'Показать сеансы',
		title: 'Показать сеансы'
	};
}

/**
 * Получить название и заголовок для команды запрета регламентных заданий
 */
export function getLockScheduledJobsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.lockJobs',
		name: 'Запретить регламентные задания',
		title: 'Запретить регламентные задания'
	};
}

/**
 * Получить название и заголовок для команды разрешения регламентных заданий
 */
export function getUnlockScheduledJobsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.session.unlockJobs',
		name: 'Разрешить регламентные задания',
		title: 'Разрешить регламентные задания'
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

