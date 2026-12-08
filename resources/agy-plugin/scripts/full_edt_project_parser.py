import argparse
import os
import re
import xml.etree.ElementTree as ET
from pathlib import Path


def load_local_dotenv(override: bool = True) -> None:
    """Загружает переменные из .env / env с поддержкой utf-8-sig, инлайн-комментариев и кроссплатформенного поиска."""
    candidates = []
    env_file = os.getenv("AGY_PROJECT_ENV") or os.getenv("ENV_FILE") or os.getenv("ENV_PATH")
    if env_file:
        candidates.append(Path(env_file))

    # Обход вверх от CWD
    cur = Path.cwd().resolve()
    for p in [cur] + list(cur.parents)[:6]:
        candidates.append(p / ".env")
        candidates.append(p / "env")

    # Каталог плагина и шаблон env-agy
    plugin_root = Path(__file__).resolve().parent.parent
    candidates.append(plugin_root / ".env")
    candidates.append(plugin_root / "env")
    candidates.append(plugin_root / "env-agy" / ".env")
    candidates.append(plugin_root / "env-agy" / "env")
    candidates.append(plugin_root.parent / "env-agy" / ".env")
    candidates.append(plugin_root.parent / "env-agy" / "env")

    for candidate in candidates:
        if candidate.is_file():
            try:
                with open(candidate, "r", encoding="utf-8-sig") as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith("#") or "=" not in line:
                            continue
                        key, val = line.split("=", 1)
                        key = key.strip()
                        val = val.strip()
                        if not (val.startswith(('"', "'")) and val.endswith(('"', "'"))):
                            if "#" in val:
                                val = val.split("#", 1)[0].strip()
                        else:
                            val = val.strip('"').strip("'")

                        if key and (override or key not in os.environ):
                            os.environ[key] = val
                            if key == "KB_1C_ROOT":
                                os.environ["1C_KB_ROOT"] = val
                            elif key == "1C_KB_ROOT" and "KB_1C_ROOT" not in os.environ:
                                os.environ["KB_1C_ROOT"] = val
                break
            except Exception:
                pass


load_local_dotenv()


def parse_args():
    parser = argparse.ArgumentParser(description="Парсер 1C:EDT в Markdown")
    parser.add_argument(
        "--src",
        "-s",
        default=os.getenv("EDT_PROJECT_SRC", "./src"),
        help="Путь к исходникам конфигурации EDT (по умолчанию: ./src или переменная EDT_PROJECT_SRC)"
    )
    parser.add_argument(
        "--out",
        "-o",
        default=os.getenv("EDT_OUTPUT_DIR", "./docs/metadata"),
        help="Каталог выгрузки Markdown (по умолчанию: ./docs/metadata или переменная EDT_OUTPUT_DIR)"
    )
    parser.add_argument(
        "--ext",
        "-e",
        default=os.getenv("EDT_EXT_SRC", ""),
        help="Путь к исходникам расширения EDT CFE (по умолчанию из EDT_EXT_SRC в .env)"
    )
    parser.add_argument(
        "--ext-out",
        default=os.getenv("EDT_EXT_OUTPUT_DIR", "./docs/metadata_ext"),
        help="Каталог выгрузки Markdown для расширения (по умолчанию из EDT_EXT_OUTPUT_DIR в .env)"
    )
    parser.add_argument(
        "--prefix",
        "-p",
        default=os.getenv("PROJECT_PREFIX", ""),
        help="Префикс собственных объектов проекта (по умолчанию из PROJECT_PREFIX в .env)"
    )
    parser.add_argument(
        "--sppr-dir",
        default=os.getenv("SPPR_EXCHANGE_DIR", ""),
        help="Каталог обмена с 1С:СППР для включения требований в Markdown-базу (по умолчанию из SPPR_EXCHANGE_DIR в .env)"
    )
    return parser.parse_args()


# True - включать и служебные методы для глубокого анализа логики
INCLUDE_INTERNAL_METHODS = True

TAG_TO_METADATA_CLASS = {
    "bots": ("Bots", "Бот"),
    "httpServices": ("HTTPServices", "HTTPСервис"),
    "webServices": ("WebServices", "WebСервис"),
    "wsReferences": ("WSReferences", "WSСсылка"),
    "integrationServices": ("IntegrationServices", "ИнтеграционныйСервис"),
    "xdtoPackages": ("XDTOPackages", "ПакетXDTO"),
    "externalDataSources": ("ExternalDataSources", "ВнешнийИсточникДанных"),
    "subsystems": ("Subsystems", "Подсистема"),
    "commonModules": ("CommonModules", "ОбщийМодуль"),
    "sessionParameters": ("SessionParameters", "ПараметрСеанса"),
    "roles": ("Roles", "Роль"),
    "commonAttributes": ("CommonAttributes", "ОбщийРеквизит"),
    "exchangePlans": ("ExchangePlans", "ПланОбмена"),
    "constants": ("Constants", "Константа"),
    "commonForms": ("CommonForms", "ОбщаяФорма"),
    "commonCommands": ("CommonCommands", "ОбщаяКоманда"),
    "commandGroups": ("CommandGroups", "ГруппаКоманд"),
    "catalogs": ("Catalogs", "Справочник"),
    "documents": ("Documents", "Документ"),
    "documentJournals": ("DocumentJournals", "ЖурналДокументов"),
    "enums": ("Enums", "Перечисление"),
    "reports": ("Reports", "Отчет"),
    "dataProcessors": ("DataProcessors", "Обработка"),
    "informationRegisters": ("InformationRegisters", "РегистрСведений"),
    "accumulationRegisters": ("AccumulationRegisters", "РегистрНакопления"),
    "chartsOfCharacteristicTypes": ("ChartsOfCharacteristicTypes", "ПланВидовХарактеристик"),
    "chartsOfAccounts": ("ChartsOfAccounts", "ПланСчетов"),
    "accountingRegisters": ("AccountingRegisters", "РегистрБухгалтерии"),
    "chartsOfCalculationTypes": ("ChartsOfCalculationTypes", "ПланВидовРасчета"),
    "businessProcesses": ("BusinessProcesses", "БизнесПроцесс"),
    "tasks": ("Tasks", "Задача"),
    "definedTypes": ("DefinedTypes", "ОпределяемыйТип"),
    "settingsStorages": ("SettingsStorages", "ХранилищеНастроек")
}

METHOD_RE = re.compile(
    r"^[ \t]*(?:&(?P<directive>НаКлиенте|НаСервере|НаСервереБезКонтекста|НаКлиентеНаСервереБезКонтекста)[ \t]*\r?\n)?[ \t]*(?P<type>Процедура|Функция)\s+(?P<name>[А-Яа-яA-Za-z0-9_]+)\s*\((?P<params>.*?)\)(?P<export>\s+Экспорт)?",
    re.IGNORECASE | re.MULTILINE
)


def clean_tag(tag: str) -> str:
    return tag.split("}")[-1] if "}" in tag else tag


def parse_type(type_elem: ET.Element) -> str:
    if type_elem is None:
        return "Неопределено"
    types = []
    for child in type_elem:
        tag = clean_tag(child.tag)
        text = child.text.strip() if child.text else ""
        if tag == "types":
            text = text.replace("cfg:", "")
            text = re.sub(r"^CatalogRef\.", "СправочникСсылка.", text)
            text = re.sub(r"^DocumentRef\.", "ДокументСсылка.", text)
            text = re.sub(r"^EnumRef\.", "ПеречислениеСсылка.", text)
            text = re.sub(r"^ChartOfCharacteristicTypesRef\.", "ПланВидовХарактеристикСсылка.", text)
            text = re.sub(r"^ChartOfAccountsRef\.", "ПланСчетовСсылка.", text)
            text = re.sub(r"^ExchangePlanRef\.", "ПланОбменаСсылка.", text)
            text = re.sub(r"^BusinessProcessRef\.", "БизнесПроцессСсылка.", text)
            text = re.sub(r"^TaskRef\.", "ЗадачаСсылка.", text)
            text = re.sub(r"^DefinedType\.", "ОпределяемыйТип.", text)
            text = text.replace("xs:string", "Строка").replace("String", "Строка")
            text = text.replace("xs:decimal", "Число").replace("Number", "Число")
            text = text.replace("xs:boolean", "Булево").replace("Boolean", "Булево")
            text = text.replace("xs:dateTime", "Дата").replace("Date", "Дата")
            types.append(text)
        elif tag == "stringQualifiers":
            length = child.find("{*}length")
            if length is not None and length.text:
                types.append(f"Строка({length.text})")
        elif tag == "numberQualifiers":
            p = child.find("{*}precision")
            s = child.find("{*}scale")
            p_val = p.text if p is not None and p.text else "10"
            s_val = s.text if s is not None and s.text else "0"
            types.append(f"Число({p_val}, {s_val})")

    unique_types = []
    for t in types:
        if t not in unique_types:
            unique_types.append(t)
    return ", ".join(unique_types) if unique_types else "Строка"


def parse_items(root: ET.Element, tag_name: str) -> list[dict]:
    items = []
    for elem in root.findall(f"{{*}}{tag_name}"):
        name_node = elem.find("{*}name")
        if name_node is None or not name_node.text:
            continue
        name = name_node.text.strip()

        syn_node = elem.find(".//{*}synonym/{*}value")
        synonym = syn_node.text.strip() if syn_node is not None and syn_node.text else name

        type_elem = elem.find("{*}type")
        type_str = parse_type(type_elem)

        items.append({"name": name, "synonym": synonym, "type": type_str})
    return items


def parse_tabular_sections(root: ET.Element) -> list[dict]:
    sections = []
    for ts in root.findall("{*}tabularSections"):
        name_node = ts.find("{*}name")
        if name_node is None or not name_node.text:
            continue
        ts_name = name_node.text.strip()
        cols = parse_items(ts, "attributes")
        sections.append({"name": ts_name, "columns": cols})
    return sections


def parse_enum_values(root: ET.Element) -> list[dict]:
    values = []
    for ev in root.findall("{*}enumValues"):
        name_node = ev.find("{*}name")
        if name_node is None or not name_node.text:
            continue
        name = name_node.text.strip()
        syn_node = ev.find(".//{*}synonym/{*}value")
        synonym = syn_node.text.strip() if syn_node is not None and syn_node.text else name
        values.append({"name": name, "synonym": synonym})
    return values


def parse_bsl_module(bsl_path: str | Path, only_export: bool = True) -> list[dict]:
    if not os.path.exists(bsl_path):
        return []
    with open(bsl_path, "r", encoding="utf-8-sig", errors="replace") as f:
        code = f.read()

    methods = []
    lines = code.splitlines()

    for idx, line in enumerate(lines):
        match = METHOD_RE.match(line)
        if match:
            is_export = bool(match.group("export"))
            if only_export and not is_export:
                continue

            m_type = match.group("type")
            m_name = match.group("name")
            m_params = match.group("params").strip()
            m_dir = match.group("directive") or ""

            comments = []
            cur_line = idx - 1
            while cur_line >= 0:
                l_text = lines[cur_line].strip()
                if l_text.startswith("//"):
                    comments.insert(0, l_text.lstrip("/ ").strip())
                    cur_line -= 1
                elif not l_text:
                    cur_line -= 1
                else:
                    break

            methods.append({
                "type": m_type,
                "name": m_name,
                "signature": f"{m_name}({m_params})",
                "directive": f"&{m_dir}" if m_dir else "",
                "is_export": is_export,
                "description": "\n  ".join(comments[:10]) if comments else "Описание отсутствует"
            })
    return methods


def generate_configuration_md(cfg_path: Path, output_base_dir: Path, project_prefix: str = ""):
    if not cfg_path.exists():
        return

    tree = ET.parse(cfg_path)
    root = tree.getroot()

    syn_node = root.find(".//{*}synonym/{*}value")
    synonym = syn_node.text.strip() if syn_node is not None and syn_node.text else "Конфигурация"

    name_node = root.find("{*}name")
    cfg_name = name_node.text.strip() if name_node is not None and name_node.text else "Configuration"

    version_node = root.find("{*}version")
    version = version_node.text.strip() if version_node is not None and version_node.text else "Не указана"

    vendor_node = root.find("{*}vendor")
    vendor = vendor_node.text.strip() if vendor_node is not None and vendor_node.text else "Фирма 1С"

    md = []
    md.append(f"# Конфигурация: {cfg_name}")
    md.append(f"- **Синоним:** {synonym}")
    md.append(f"- **Версия:** {version}")
    md.append(f"- **Поставщик:** {vendor}")
    if project_prefix:
        md.append(f"- **ПрефиксДоработокПроекта:** `{project_prefix}`")
    md.append("- **ТипОбъекта:** Главный узел конфигурации (Мастер-реестр всех метаданных)\n")

    # 1. МОДУЛИ КОНФИГУРАЦИИ
    config_dir = cfg_path.parent
    app_modules = [
        ("ManagedApplicationModule.bsl", "Модуль управляемого приложения", "Точка входа тонкого и веб-клиента."),
        ("SessionModule.bsl", "Модуль сеанса", "Инициализация параметров сеанса."),
        ("OrdinaryApplicationModule.bsl", "Модуль обычного приложения", "Точка входа толстого клиента."),
        ("ExternalConnectionModule.bsl", "Модуль внешнего соединения", "Инициализация при COM-соединениях."),
    ]

    md.append("## Глобальные модули конфигурации")
    for file_name, mod_title, mod_purpose in app_modules:
        file_path = config_dir / file_name
        file_exists = file_path.exists()
        md.append(f"### {mod_title} (`{file_name}`)")
        md.append(f"- **Назначение:** {mod_purpose}")
        md.append(f"- **Статус:** `{'Присутствует на диске' if file_exists else 'Отсутствует'}`")

        if file_exists:
            methods = parse_bsl_module(file_path, only_export=False)
            if methods:
                md.append("#### Обработчики событий и методы:")
                for m in methods:
                    d_str = f" `{m['directive']}`" if m['directive'] else ""
                    exp_str = " `Экспорт`" if m['is_export'] else " `Событие`"
                    md.append(f"- **{m['type']}** `{m['signature']}`{d_str}{exp_str}")
                    if m['description'] and m['description'] != "Описание отсутствует":
                        md.append(f"  - *Описание:* {m['description'].splitlines()[0]}")
        md.append("")

    # 2. РЕЕСТР ОБЪЕКТОВ МЕТАДАННЫХ
    grouped_objects = {}
    for child in root:
        tag = clean_tag(child.tag)
        if child.text and "." in child.text:
            grouped_objects.setdefault(tag, []).append(child.text.strip())

    # Выделяем собственные объекты проекта по префиксу
    prefix_lower = project_prefix.strip().lower()
    if prefix_lower:
        custom_refs = []
        for refs in grouped_objects.values():
            for ref in refs:
                if ref.split(".")[-1].lower().startswith(prefix_lower):
                    custom_refs.append(ref)
        if custom_refs:
            md.append(f"## Собственные объекты проекта (префикс `{project_prefix}`) — {len(custom_refs)} шт.")
            for ref in sorted(custom_refs):
                md.append(f"- `{ref}`")
            md.append("")

    md.append("## Общая структура конфигурации (Реестр объектов)")
    IGNORED_TAGS = {"commonPictures", "styleItems", "roles"}

    priority_order = [
        "subsystems", "catalogs", "documents", "documentJournals",
        "accumulationRegisters", "informationRegisters", "accountingRegisters",
        "chartsOfCharacteristicTypes", "chartsOfAccounts", "businessProcesses",
        "tasks", "reports", "dataProcessors", "commonModules", "bots",
        "httpServices", "webServices", "exchangePlans", "constants"
    ]

    handled_tags = set()
    for tag in priority_order:
        if tag in grouped_objects:
            refs = grouped_objects[tag]
            class_title = TAG_TO_METADATA_CLASS.get(tag, (tag, tag))[1]
            md.append(f"### {class_title} (`{tag}`) — {len(refs)} шт.")
            for ref in sorted(refs):
                md.append(f"- `{ref}`")
            md.append("")
            handled_tags.add(tag)

    other_tags = [t for t in grouped_objects if t not in handled_tags]
    if other_tags:
        md.append("### Вспомогательные метаданные")
        for tag in sorted(other_tags):
            refs = grouped_objects[tag]
            class_title = TAG_TO_METADATA_CLASS.get(tag, (tag, tag))[1]
            if tag in IGNORED_TAGS:
                md.append(f"- **{class_title} (`{tag}`):** всего {len(refs)} шт. (список исключен для оптимизации контекста).")
            else:
                md.append(f"- **{class_title} (`{tag}`):** {len(refs)} шт. (`{', '.join(sorted(refs)[:10])}`{'...' if len(refs) > 10 else ''})")
        md.append("")

    target_dir = output_base_dir / "Configuration"
    target_dir.mkdir(parents=True, exist_ok=True)
    out_file = target_dir / "Configuration.md"
    with open(out_file, "w", encoding="utf-8") as f_out:
        f_out.write("\n".join(md))
    print(f"  Мастер-реестр Configuration.md сохранен в: {out_file}")


def convert_object_to_md(class_ru: str, obj_name: str, mdo_path: Path, bsl_files: dict, project_prefix: str = "") -> str:
    tree = ET.parse(mdo_path)
    root = tree.getroot()

    syn_node = root.find(".//{*}synonym/{*}value")
    synonym = syn_node.text.strip() if syn_node is not None and syn_node.text else obj_name

    DATA_TABLE_CLASSES = {
        "Справочник": "Справочники",
        "Документ": "Документы",
        "ЖурналДокументов": "ЖурналыДокументов",
        "РегистрСведений": "РегистрыСведений",
        "РегистрНакопления": "РегистрыНакопления",
        "РегистрБухгалтерии": "РегистрыБухгалтерии",
        "РегистрРасчета": "РегистрыРасчета",
        "ПланСчетов": "ПланыСчетов",
        "ПланВидовХарактеристик": "ПланыВидовХарактеристик",
        "ПланОбмена": "ПланыОбмена",
        "БизнесПроцесс": "БизнесПроцессы",
        "Задача": "Задачи",
    }

    NON_TABLE_CLASSES = {
        "Бот": ("Боты", "Чат-бот системы взаимодействия"),
        "Обработка": ("Обработки", "Алгоритмическая обработка"),
        "Отчет": ("Отчеты", "Отчет СКД"),
        "ОбщийМодуль": ("", "Библиотека процедур и функций"),
        "HTTPСервис": ("HTTPСервисы", "REST / HTTP API эндпоинт"),
        "WebСервис": ("WebСервисы", "SOAP API сервис"),
    }

    is_custom = bool(project_prefix and obj_name.lower().startswith(project_prefix.strip().lower()))

    md = []
    md.append(f"# {class_ru}: {obj_name}")
    md.append(f"- **Синоним:** {synonym}")
    md.append(f"- **ПолноеИмя:** {class_ru}.{obj_name}")
    if is_custom:
        md.append(f"- **Принадлежность:** Собственный объект проекта (разрешена прямая модификация в исходниках EDT)\n")

    if class_ru in DATA_TABLE_CLASSES:
        manager = DATA_TABLE_CLASSES[class_ru]
        md.append(f"- **ИмяТаблицыЗапроса:** {class_ru}.{obj_name}")
        md.append(f"- **МенеджерВКоде:** {manager}.{obj_name}\n")
    elif class_ru in NON_TABLE_CLASSES:
        manager, desc = NON_TABLE_CLASSES[class_ru]
        if manager:
            md.append(f"- **ОбращениеВКоде:** {manager}.{obj_name}")
        else:
            md.append(f"- **ОбращениеВКоде:** {obj_name}")
        md.append(f"- **ТипОбъекта:** {desc} (не является таблицей БД, запросы к нему не применяются)\n")
    elif class_ru == "Константа":
        md.append(f"- **МенеджерВКоде:** Константы.{obj_name}")
        md.append(f"- **ИмяТаблицыЗапроса:** Константы.{obj_name}\n")
    else:
        md.append("")

    std_attrs = [
        sa.find("{*}name").text
        for sa in root.findall("{*}standardAttributes")
        if sa.find("{*}name") is not None and sa.find("{*}name").text in ["Code", "Description", "Number", "Date", "Parent"]
    ]
    if std_attrs:
        md.append(f"- **СтандартныеРеквизиты:** {', '.join(std_attrs)}\n")

    based_on = []
    for bo in root.findall("{*}basedOn"):
        if bo.text:
            text = bo.text.strip().replace("cfg:", "")
            text = re.sub(r"^Catalog\.", "Справочник.", text)
            text = re.sub(r"^Document\.", "Документ.", text)
            text = re.sub(r"^BusinessProcess\.", "БизнесПроцесс.", text)
            based_on.append(text)
    if based_on:
        md.append(f"- **ВводитсяНаОсновании:** {', '.join(based_on)}\n")

    reg_records = []
    for rr in root.findall("{*}registerRecords"):
        if rr.text:
            text = rr.text.strip().replace("cfg:", "")
            text = re.sub(r"^AccumulationRegister\.", "РегистрНакопления.", text)
            text = re.sub(r"^InformationRegister\.", "РегистрСведений.", text)
            text = re.sub(r"^AccountingRegister\.", "РегистрБухгалтерии.", text)
            reg_records.append(text)
    if reg_records:
        md.append("## Движения по регистрам")
        for r in reg_records:
            md.append(f"- `{r}`")
        md.append("")

    if class_ru == "Перечисление":
        values = parse_enum_values(root)
        if values:
            md.append("## Значения перечисления")
            md.append("| Имя | Синоним |")
            md.append("| :--- | :--- |")
            for v in values:
                md.append(f"| {v['name']} | {v['synonym']} |")
            md.append("")

    if class_ru == "ОпределяемыйТип":
        type_elem = root.find("{*}type")
        if type_elem is not None:
            md.append(f"- **Тип:** `{parse_type(type_elem)}`\n")

    if class_ru == "Константа":
        type_elem = root.find("{*}type")
        if type_elem is not None:
            md.append(f"- **ТипЗначения:** `{parse_type(type_elem)}`\n")

    dims = parse_items(root, "dimensions")
    if dims:
        md.append("## Измерения")
        md.append("| Имя | Синоним | Тип |")
        md.append("| :--- | :--- | :--- |")
        for d in dims:
            md.append(f"| {d['name']} | {d['synonym']} | `{d['type']}` |")
        md.append("")

    resources = parse_items(root, "resources")
    if resources:
        md.append("## Ресурсы")
        md.append("| Имя | Синоним | Тип |")
        md.append("| :--- | :--- | :--- |")
        for r in resources:
            md.append(f"| {r['name']} | {r['synonym']} | `{r['type']}` |")
        md.append("")

    attrs = parse_items(root, "attributes")
    if attrs:
        header = "## Реквизиты" if not (dims or resources) else "## Реквизиты регистра"
        md.append(header)
        md.append("| Имя | Синоним | Тип |")
        md.append("| :--- | :--- | :--- |")
        for a in attrs:
            md.append(f"| {a['name']} | {a['synonym']} | `{a['type']}` |")
        md.append("")

    tables = parse_tabular_sections(root)
    for t in tables:
        md.append(f"## Табличная часть: {t['name']}")
        md.append(f"- **ИмяТаблицы:** {class_ru}.{obj_name}.{t['name']}")
        md.append("| Колонка | Синоним | Тип |")
        md.append("| :--- | :--- | :--- |")
        for c in t["columns"]:
            md.append(f"| {c['name']} | {c['synonym']} | `{c['type']}` |")
        md.append("")

    if class_ru == "РегистрНакопления":
        reg_type_node = root.find("{*}registerType")
        is_balances = reg_type_node is None or reg_type_node.text != "Turnovers"
        md.append("## Виртуальные таблицы запросов")
        dim_names = [d['name'] for d in dims]
        if is_balances:
            res_names = [f"{r['name']}Остаток" for r in resources]
            md.append(f"- **{class_ru}.{obj_name}.Остатки(&Период, &Условие)**")
            md.append(f"  - Доступные поля: `{', '.join(dim_names + res_names)}`")
            res_turns = [f"{r['name']}Приход, {r['name']}Расход, {r['name']}Оборот" for r in resources]
            md.append(f"- **{class_ru}.{obj_name}.ОстаткиИОбороты(&Начало, &Конец, &Периодичность, &Метод, &Условие)**")
            md.append(f"  - Доступные поля: `{', '.join(dim_names + res_names + res_turns)}`")
        else:
            res_names = [f"{r['name']}Оборот" for r in resources]
            md.append(f"- **{class_ru}.{obj_name}.Обороты(&Начало, &Конец, &Периодичность, &Условие)**")
            md.append(f"  - Доступные поля: `{', '.join(dim_names + res_names)}`")
        md.append("")
    elif class_ru == "РегистрСведений":
        dim_names = [d['name'] for d in dims]
        res_names = [r['name'] for r in resources]
        md.append("## Виртуальные таблицы запросов")
        md.append(f"- **{class_ru}.{obj_name}.СрезПоследних(&Период, &Условие)**")
        md.append(f"  - Доступные поля: `{', '.join(dim_names + res_names + ['Период'])}`")
        md.append(f"- **{class_ru}.{obj_name}.СрезПервых(&Период, &Условие)**")
        md.append(f"  - Доступные поля: `{', '.join(dim_names + res_names + ['Период'])}`\n")

    for mod_title, bsl_path in bsl_files.items():
        methods = parse_bsl_module(bsl_path, only_export=not INCLUDE_INTERNAL_METHODS)
        if methods:
            export_methods = [m for m in methods if m['is_export']]
            internal_methods = [m for m in methods if not m['is_export']]

            if export_methods:
                md.append(f"## Экспортные методы ({mod_title})")
                for m in export_methods:
                    d_str = f" `{m['directive']}`" if m['directive'] else ""
                    md.append(f"### {m['type']} {m['name']}{d_str}")
                    md.append(f"- **Синтаксис:** `{m['signature']}`")
                    md.append(f"- **Описание:**\n  {m['description']}\n")

            if internal_methods:
                md.append(f"## Служебные методы ({mod_title}) — только для анализа внутренней логики")
                for m in internal_methods:
                    d_str = f" `{m['directive']}`" if m['directive'] else ""
                    md.append(f"### [Локальный] {m['type']} {m['name']}{d_str}")
                    md.append(f"- **Синтаксис:** `{m['signature']}`")
                    if m['description'] and m['description'] != "Описание отсутствует":
                        md.append(f"- **Описание:**\n  {m['description']}\n")

    return "\n".join(md)


def process_project_tree(project_src: Path, output_dir: Path, project_prefix: str, label: str = "основной конфигурации"):
    cfg_path = project_src / "Configuration" / "Configuration.mdo"
    if not cfg_path.exists():
        print(f"[{label}] Файл Configuration.mdo не найден по пути: {cfg_path}")
        return 0

    output_dir.mkdir(parents=True, exist_ok=True)
    print(f"\n=== Анализ реестра Configuration.mdo ({label}: {project_src}) ===")
    root = ET.parse(cfg_path).getroot()

    print(f"Генерация {output_dir / 'Configuration' / 'Configuration.md'}...")
    generate_configuration_md(cfg_path, output_dir, project_prefix)

    objects_to_process = []
    for child in root:
        tag = clean_tag(child.tag)
        if not child.text:
            continue
        full_ref = child.text.strip()
        if "." not in full_ref:
            continue
        obj_name = full_ref.split(".")[-1]
        if tag in TAG_TO_METADATA_CLASS:
            folder, class_ru = TAG_TO_METADATA_CLASS[tag]
        else:
            type_prefix = full_ref.split(".")[0]
            folder = type_prefix + "s" if not type_prefix.endswith("s") else type_prefix
            class_ru = type_prefix
        objects_to_process.append((folder, class_ru, obj_name))

    print(f"Всего объектов в манифесте ({label}): {len(objects_to_process)}")

    processed_count = 0
    for folder, class_ru, obj_name in objects_to_process:
        obj_dir = project_src / folder / obj_name
        mdo_file = obj_dir / f"{obj_name}.mdo"
        if not mdo_file.exists():
            continue

        target_dir = output_dir / folder
        target_dir.mkdir(parents=True, exist_ok=True)

        bsl_files = {}
        if folder == "CommonModules":
            bsl_files["Общий модуль"] = obj_dir / "Module.bsl"
        elif folder == "Bots":
            bot_mod = obj_dir / "BotModule.bsl"
            base_mod = obj_dir / "Module.bsl"
            if bot_mod.exists():
                bsl_files["Модуль бота"] = bot_mod
            elif base_mod.exists():
                bsl_files["Модуль бота"] = base_mod
        else:
            candidates = {
                "Модуль менеджера": obj_dir / "ManagerModule.bsl",
                "Модуль объекта": obj_dir / "ObjectModule.bsl",
                "Модуль набора записей": obj_dir / "RecordSetModule.bsl",
                "Модуль команды": obj_dir / "CommandModule.bsl"
            }
            for title, path in candidates.items():
                if path.exists():
                    bsl_files[title] = path

            forms_dir = obj_dir / "Forms"
            if forms_dir.exists():
                for form_name in os.listdir(forms_dir):
                    form_mod = forms_dir / form_name / "Module.bsl"
                    if form_mod.exists():
                        bsl_files[f"Форма: {form_name}"] = form_mod

        try:
            md_text = convert_object_to_md(class_ru, obj_name, mdo_file, bsl_files, project_prefix)
            out_file = target_dir / f"{obj_name}.md"
            with open(out_file, "w", encoding="utf-8") as f_out:
                f_out.write(md_text)
            processed_count += 1
            if processed_count % 100 == 0:
                print(f"  [{label}] Обработано объектов: {processed_count}...")
        except Exception as e:
            print(f"Ошибка при обработке {obj_name} ({mdo_file}): {e}")

    print(f"[{label}] Успешно сформировано {processed_count} файлов объектов + Configuration.md!")
    print(f"Результат сохранен в каталог: {output_dir}")
    return processed_count


def generate_sppr_requirements_md(sppr_dir: Path, output_dir: Path) -> int:
    """Формирует сводку требований и сценариев СППР в SPPR_Requirements.md для агентов фабрики."""
    if not sppr_dir.exists() or not sppr_dir.is_dir():
        return 0

    lines = [
        "# Требования и сценарии из 1С:СППР\n",
        f"Источник обмена СППР: `{sppr_dir}`\n",
    ]
    count = 0

    feature_files = sorted(sppr_dir.rglob("*.feature"))
    if feature_files:
        lines.append("## BDD-сценарии (.feature)\n")
        for f_path in feature_files:
            rel = f_path.relative_to(sppr_dir).as_posix()
            title = f_path.stem
            try:
                content = f_path.read_text(encoding="utf-8-sig", errors="replace")
                for raw_line in content.splitlines():
                    stripped = raw_line.strip()
                    if stripped.startswith(("Функционал:", "Feature:")):
                        title = stripped
                        break
            except Exception:
                pass
            lines.append(f"- `{rel}` — {title}")
            count += 1
        lines.append("")

    doc_files = sorted(
        list(sppr_dir.rglob("*.json"))
        + list(sppr_dir.rglob("*.md"))
        + list(sppr_dir.rglob("*.xml"))
    )
    if doc_files:
        lines.append("## Файлы требований и спецификаций СППР\n")
        for d_path in doc_files:
            rel = d_path.relative_to(sppr_dir).as_posix()
            lines.append(f"- `{rel}`")
            count += 1
        lines.append("")

    if count > 0:
        output_dir.mkdir(parents=True, exist_ok=True)
        out_file = output_dir / "SPPR_Requirements.md"
        out_file.write_text("\n".join(lines), encoding="utf-8")
        print(f"[СППР] Сформирована сводка требований ({count} файлов): {out_file}")
    return count


def run():
    args = parse_args()
    project_src = Path(args.src).resolve()
    output_dir = Path(args.out).resolve()
    project_prefix = args.prefix.strip()

    main_count = process_project_tree(project_src, output_dir, project_prefix, label="Основная конфигурация")
    ext_count = 0

    if args.ext:
        ext_src = Path(args.ext).resolve()
        if ext_src.exists():
            ext_out = Path(args.ext_out).resolve()
            ext_count = process_project_tree(ext_src, ext_out, project_prefix, label="Расширение CFE")
        else:
            print(f"\n[Расширение CFE] Каталог не найден: {ext_src}")

    sppr_count = 0
    if args.sppr_dir:
        sppr_count = generate_sppr_requirements_md(Path(args.sppr_dir).resolve(), output_dir)

    print(f"\n[ИТОГО] Конфигурация: {main_count}, Расширение: {ext_count}, СППР: {sppr_count}")


if __name__ == "__main__":
    run()
