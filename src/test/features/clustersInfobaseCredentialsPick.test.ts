import * as assert from 'node:assert';
import { isInfobaseRejection } from '../../features/clusters/engine/clusterCredentialsCore';
import { describeRacFailure } from '../../features/clusters/engine/racProtocol';

suite('выбор набора для базы', () => {
	test('повторный выбор предлагается только на отказ самой базы', () => {
		assert.strictEqual(
			isInfobaseRejection(describeRacFailure(1, '', 'Недостаточно прав пользователя на информационную базу')),
			true
		);
		assert.strictEqual(
			isInfobaseRejection(describeRacFailure(1, '', 'Администратор кластера не аутентифицирован')),
			false
		);
		assert.strictEqual(
			isInfobaseRejection(describeRacFailure(1, '', 'Ошибка соединения с сервером администрирования')),
			false
		);
	});
});
