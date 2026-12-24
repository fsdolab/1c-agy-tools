import * as assert from 'node:assert';
import * as path from 'node:path';
import {
	exclusiveInfobaseLogLine,
	infobaseHolder,
	registerInfobaseHolder,
	type InfobaseHolder,
} from '../../shared/runtime/executionContracts';

/** Держатель, который занимает указанную базу. */
function holderOf(label: string, infobase: string | undefined): InfobaseHolder {
	return {
		label,
		heldInfobase: () => infobase,
		release: async () => true,
		restore: async () => undefined,
	};
}

suite('монопольный доступ к информационной базе', () => {
	const registrations: { dispose(): void }[] = [];

	teardown(() => {
		for (const registration of registrations.splice(0)) {
			registration.dispose();
		}
	});

	test('держатель находится по абсолютному пути своей базы', () => {
		const first = path.resolve('/w/первый/build/ib');
		const second = path.resolve('/w/второй/build/ib');
		const server = holderOf('Сервер первого', first);
		registrations.push(registerInfobaseHolder(server));

		assert.strictEqual(infobaseHolder(first), server);
		assert.strictEqual(infobaseHolder(path.join(first, '.')), server);
		assert.strictEqual(infobaseHolder(second), undefined, 'база другого проекта не занята');
	});

	test('на Windows путь базы сравнивается без учёта регистра', function () {
		if (process.platform !== 'win32') {
			this.skip();
		}
		const infobase = path.resolve('/w/Проект/build/ib');
		const server = holderOf('Сервер', infobase);
		registrations.push(registerInfobaseHolder(server));

		assert.strictEqual(infobaseHolder(infobase.toUpperCase()), server);
	});

	test('держатель без базы и снятый с регистрации базу не держит', () => {
		const infobase = path.resolve('/w/проект/build/ib');
		registrations.push(registerInfobaseHolder(holderOf('Остановлен', undefined)));
		const registration = registerInfobaseHolder(holderOf('Запущен', infobase));

		assert.strictEqual(infobaseHolder(infobase)?.label, 'Запущен');
		registration.dispose();
		assert.strictEqual(infobaseHolder(infobase), undefined);
	});

	test('строка журнала называет проект, профиль и базу', () => {
		assert.strictEqual(
			exclusiveInfobaseLogLine('X', 'env.json', '/F./build/ib'),
			'Проект: X, профиль: env.json, база: /F./build/ib'
		);
	});
});
