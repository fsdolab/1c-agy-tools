/**
 * Отдельная панель «Свойства»: показывает свойства того, что выделено, откуда бы выделение ни пришло.
 *
 * Содержимое описывается данными, а не разметкой: источник отдаёт группы и строки
 * (`PropertyPaletteState`), панель их рисует. Так один и тот же механизм обслуживает элементы
 * формы, объекты метаданных и всё, что появится дальше.
 *
 * @module propertyPaletteView
 */

import * as vscode from 'vscode';
import { registerFocusedSave, SAVE_REQUEST_MESSAGE } from '../editors/formPanels';
import { loadWebviewTemplate } from '../../shared/webviewTemplate';

export const PROPERTY_PALETTE_VIEW_ID = '1c-agy-tools-properties-palette';

/** Панель свойств в фокусе. */
export const PROPERTY_PALETTE_FOCUSED = '1c-agy-tools.propertiesPaletteFocused';

/** Вид редактора значения. */
export type PropertyControlKind =
	| 'text'
	| 'multiline'
	| 'number'
	| 'boolean'
	| 'select'
	| 'reference'
	| 'event'
	| 'type'
	| 'dataPath'
	| 'picker'
	| 'commandName'
	| 'picture'
	| 'shortcut'
	| 'color'
	| 'font'
	| 'format';

/** Одно свойство: путь в модели источника, подпись и значение. */
export interface PropertyRow {
	readonly key: string;
	readonly label: string;
	readonly kind: PropertyControlKind;
	readonly value?: string;
	readonly options?: readonly { readonly value: string; readonly label: string }[];
	/** Свойство только для чтения: источник его не записывает. */
	readonly readonly?: boolean;
	/** От значения зависит состав строк: выбор перестраивает панель, не записывая файл. */
	readonly rebuilds?: boolean;
	/** Пояснение к свойству: показывается внизу панели у выделенной строки. */
	readonly hint?: string;
	/** Состояние свойства заимствованного узла: отметка под подписью. */
	readonly state?: { readonly label: string; readonly hint: string; readonly changed: boolean };
	/** Полезная нагрузка для диалога выбора типа (`kind === 'type'`). */
	readonly typePayload?: unknown;
	/** Подпись кнопки пикера (`kind === 'picker'`, по умолчанию `...`). */
	readonly buttonLabel?: string;
	/** Показывать кнопку очистки `×` (`kind === 'picker'`). */
	readonly clearable?: boolean;
	/** Идентификатор действия пикера (`mainTable`, `dynamicListSettings`, `rolesAccess`, ...). */
	readonly pickerAction?: string;
	/** Дополнительная полезная нагрузка пикера. */
	readonly pickerPayload?: unknown;
}

/** Изменённые значения: ключ строки -> новое значение. */
export type PropertyEdits = Readonly<Record<string, string>>;

/**
 * Записывает изменения источника.
 *
 * @returns Свойства после записи; источник перечитывает их сам.
 * @throws Текст ошибки показывается в панели.
 */
export type PropertyApplyHandler = (edits: PropertyEdits) => Promise<PropertyPaletteState | undefined>;

/**
 * Переход к обработчику события (или создание нового обработчика).
 *
 * @returns Обновлённые свойства после привязки обработчика, если привязка изменилась.
 */
export type PropertyEventActionHandler = (
	eventKey: string,
	handlerName: string
) => Promise<PropertyPaletteState | undefined>;

/** Открытие диалога выбора типа из строки `kind === 'type'`. */
export type PropertyTypePickerHandler = (key: string) => Promise<PropertyPaletteState | undefined>;

/** Открытие диалога выбора пути к данным из строки `kind === 'dataPath'`. */
export type PropertyDataPathPickerHandler = (key: string, currentValue: string) => Promise<void>;

/**
 * Пересобирает свойства с наложенной правкой, не записывая файл.
 *
 * Нужен свойствам, от которых зависит состав строк: выбрали тип - под ним появились
 * его квалификаторы, как в конфигураторе.
 *
 * @returns Свойства с учётом правки или undefined, если пересобрать нечем
 */
export type PropertyPreviewHandler = (edits: PropertyEdits) => Promise<PropertyPaletteState | undefined>;

/** Группа свойств: заголовок и строки в порядке источника. */
export interface PropertyGroup {
	readonly title: string;
	readonly rows: readonly PropertyRow[];
}

/** Предупреждение / баннер в верхней части палитры свойств. */
export interface PropertyPaletteBanner {
	readonly severity: 'error' | 'warning';
	readonly text: string;
	readonly actionLabel?: string;
	readonly actionKey?: string;
}

/** Состояние панели: что выделено и какие у него свойства. */
export interface PropertyPaletteState {
	/** Кто выделен: имя элемента, объекта, реквизита. */
	readonly title: string;
	/** Вид выделенного: тип элемента формы, вид объекта метаданных. */
	readonly subtitle?: string;
	/** Предупреждение или кнопка быстрого ремонта (например, для сломанного DynamicList). */
	readonly banner?: PropertyPaletteBanner;
	readonly groups: readonly PropertyGroup[];
	/** Что показать вместо списка, когда свойств нет: иначе панель скажет «ничего не выделено». */
	readonly emptyText?: string;
}

export class PropertyPaletteViewProvider implements vscode.WebviewViewProvider {
	private _view: vscode.WebviewView | undefined;
	private _besidePanel: vscode.WebviewPanel | undefined;
	private _state: PropertyPaletteState | undefined;
	/** Кто последним показал свойства: чужой источник не гасит чужое выделение. */
	private _ownerId: string | undefined;
	private _onApply: PropertyApplyHandler | undefined;
	private _onPreview: PropertyPreviewHandler | undefined;
	private _onEventAction: PropertyEventActionHandler | undefined;
	private _onTypePicker: PropertyTypePickerHandler | undefined;
	private _onDataPathPicker: PropertyDataPathPickerHandler | undefined;
	private _onSaveShortcut: (() => void | Promise<void>) | undefined;
	private readonly _onDidChangeVisibility = new vscode.EventEmitter<void>();
	/** Фокус в этой панели. */
	private _inputFocused = false;
	private _besideFocused = false;
	private _focusedSave: vscode.Disposable | undefined;

	/** Панель открыта: пока она закрыта, источникам незачем читать свойства. */
	readonly onDidChangeVisibility = this._onDidChangeVisibility.event;

	constructor(private readonly _extensionUri: vscode.Uri) {}

	get visible(): boolean {
		return this._view?.visible === true;
	}

	/** Кто сейчас показан: источник не должен перебивать чужое выделение без действия пользователя. */
	get owner(): string | undefined {
		return this._ownerId;
	}

	async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
		this._view = view;
		this._focusedSave?.dispose();
		this._focusedSave = registerFocusedSave(
			() => this._inputFocused || this._besideFocused,
			() => this.requestSave()
		);
		view.onDidChangeVisibility(() => this._onDidChangeVisibility.fire());
		view.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, 'resources')],
		};
		view.webview.html = await this.html();
		view.webview.onDidReceiveMessage((message: unknown) => {
			this.handleMessage(message);
		});
		view.onDidDispose(() => {
			this._view = undefined;
			this._focusedSave?.dispose();
			this._focusedSave = undefined;
			this.setInputFocused(false);
		});
		this.push();
		this._onDidChangeVisibility.fire();
	}

	/** Открывает палитру свойств отдельной вкладкой справа (`ViewColumn.Beside`) для одновременного просмотра с деревом метаданных. */
	async openBeside(): Promise<void> {
		if (this._besidePanel) {
			this._besidePanel.reveal(vscode.ViewColumn.Beside, true);
			return;
		}
		const panel = vscode.window.createWebviewPanel(
			'1cPropertiesBeside',
			'1С: Свойства',
			{ viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, 'resources')],
			}
		);
		this._besidePanel = panel;
		panel.webview.html = await this.html();
		panel.webview.onDidReceiveMessage((message: unknown) => {
			this.handleMessage(message, true);
		});
		panel.onDidChangeViewState((e) => {
			this._besideFocused = e.webviewPanel.active;
		});
		panel.onDidDispose(() => {
			this._besidePanel = undefined;
			this._besideFocused = false;
		});
		this.push();
	}

	private handleMessage(message: unknown, fromBeside = false): void {
		const msg = message as { type?: string; edits?: PropertyEdits; key?: string; handler?: string; currentValue?: string } | null;
		if (msg?.type === 'ready') {
			this.push();
		} else if (msg?.type === 'apply') {
			void this.apply(msg.edits ?? {});
		} else if (msg?.type === 'preview') {
			void this.preview(msg.edits ?? {});
		} else if (msg?.type === 'eventAction' && typeof msg.key === 'string') {
			void this.triggerEventAction(msg.key, msg.handler ?? '');
		} else if (msg?.type === 'typePickerAction' && typeof msg.key === 'string') {
			void this.triggerTypePickerAction(msg.key);
		} else if (msg?.type === 'pickDataPath' && typeof msg.key === 'string') {
			void this._onDataPathPicker?.(msg.key, msg.currentValue ?? '');
		} else if (msg?.type === 'saveShortcut') {
			void this._onSaveShortcut?.();
		} else if (msg?.type === 'focus') {
			if (fromBeside) {
				this._besideFocused = true;
			} else {
				this.setInputFocused(true);
			}
		} else if (msg?.type === 'blur') {
			if (fromBeside) {
				this._besideFocused = false;
			} else {
				this.setInputFocused(false);
			}
		}
	}

	/**
	 * Показывает свойства выделенного.
	 *
	 * @param ownerId Источник выделения: панель гаснет только по его же команде.
	 * @param state Что показать.
	 * @param onApply Запись изменений; без него свойства только для чтения.
	 */
	show(
		ownerId: string,
		state: PropertyPaletteState,
		onApply?: PropertyApplyHandler,
		onPreview?: PropertyPreviewHandler,
		onEventAction?: PropertyEventActionHandler,
		onTypePicker?: PropertyTypePickerHandler,
		onDataPathPicker?: PropertyDataPathPickerHandler,
		onSaveShortcut?: () => void | Promise<void>
	): void {
		this._ownerId = ownerId;
		this._state = state;
		this._onApply = onApply;
		this._onPreview = onPreview;
		this._onEventAction = onEventAction;
		this._onTypePicker = onTypePicker;
		this._onDataPathPicker = onDataPathPicker;
		this._onSaveShortcut = onSaveShortcut;
		this.push();
		this.syncHeader();
	}

	/** Устанавливает значение в черновик открытой палитры извне (например, после модального выбора пути). */
	setDraftValue(key: string, value: string): void {
		this.postToAll({ type: 'setDraftValue', key, value });
	}

	/** Выделяет и прокручивает строку свойства по её ключу. */
	focusRow(key: string): void {
		this.postToAll({ type: 'focusPaletteRow', key });
	}

	/** Убирает свойства, если панель показывает выделение этого источника. */
	clear(ownerId: string): void {
		if (this._ownerId !== ownerId) {
			return;
		}
		this.reset();
	}

	/** Просит панель записать черновик. */
	requestSave(): void {
		this.postToAll(SAVE_REQUEST_MESSAGE);
	}

	private setInputFocused(focused: boolean): void {
		this._inputFocused = focused;
		void vscode.commands.executeCommand('setContext', PROPERTY_PALETTE_FOCUSED, focused);
	}

	/** Убирает свойства, чьи бы они ни были: так панель гаснет при смене проекта. */
	reset(): void {
		this._ownerId = undefined;
		this._state = undefined;
		this._onApply = undefined;
		this._onPreview = undefined;
		this._onEventAction = undefined;
		this._onTypePicker = undefined;
		this._onDataPathPicker = undefined;
		this._onSaveShortcut = undefined;
		this.push();
		this.syncHeader();
	}

	/**
	 * Пересобирает свойства с черновиком правок: файл не меняется, меняется только показ.
	 */
	private async preview(edits: PropertyEdits): Promise<void> {
		const handler = this._onPreview;
		if (!handler) {
			return;
		}
		try {
			const state = await handler(edits);
			if (state) {
				this._state = state;
				this.postToAll({ type: 'rebuilt', state, edits });
			}
		} catch {
			// Пересборка показа не критична: панель останется с прежним составом строк
		}
	}

	/** Записывает изменения и показывает свойства заново: в файле лежит уже другое. */
	private async apply(edits: PropertyEdits): Promise<void> {
		const handler = this._onApply;
		if (!handler) {
			this.postToAll({ type: 'applied', ok: false, error: 'Свойства только для чтения' });
			return;
		}
		try {
			const state = await handler(edits);
			if (state) {
				this._state = state;
			}
			this.postToAll({ type: 'applied', ok: true, state: this._state });
			this.syncHeader();
		} catch (e) {
			this.postToAll({
				type: 'applied',
				ok: false,
				error: e instanceof Error ? e.message : String(e),
			});
		}
	}

	private async triggerEventAction(eventKey: string, handlerName: string): Promise<void> {
		const handler = this._onEventAction;
		if (!handler) {
			return;
		}
		try {
			const state = await handler(eventKey, handlerName);
			if (state) {
				this._state = state;
				this.postToAll({ type: 'applied', ok: true, state: this._state });
				this.syncHeader();
			}
		} catch (e) {
			this.postToAll({
				type: 'applied',
				ok: false,
				error: e instanceof Error ? e.message : String(e),
			});
		}
	}

	private async triggerTypePickerAction(key: string): Promise<void> {
		const handler = this._onTypePicker;
		if (!handler) {
			return;
		}
		try {
			const state = await handler(key);
			if (state) {
				this._state = state;
				this.postToAll({ type: 'applied', ok: true, state: this._state });
				this.syncHeader();
			}
		} catch (e) {
			this.postToAll({
				type: 'applied',
				ok: false,
				error: e instanceof Error ? e.message : String(e),
			});
		}
	}

	/** В заголовке панели видно, чьи свойства показаны: имя выделенного рядом с названием плашки. */
	private syncHeader(): void {
		if (this._view) {
			this._view.description = this._state?.title;
		}
		if (this._besidePanel) {
			this._besidePanel.title = this._state?.title ? `Свойства: ${this._state.title}` : '1С: Свойства';
		}
	}

	private postToAll(message: unknown): void {
		void this._view?.webview.postMessage(message);
		void this._besidePanel?.webview.postMessage(message);
	}

	private push(): void {
		this.postToAll({
			type: 'state',
			state: this._state,
			editable: this._onApply !== undefined,
		});
	}

	private async html(): Promise<string> {
		return loadWebviewTemplate(this._extensionUri, 'property-palette.html');
	}
}
