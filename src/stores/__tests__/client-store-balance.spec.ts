import { observer } from '@/external/bot-skeleton';
import ClientStore from '@/stores/client-store';
import type RootStore from '@/stores/root-store';

describe('ClientStore authorization', () => {
    it('stores the current account balance from the api.authorize event', () => {
        const client = new ClientStore({} as RootStore);

        observer.emit('api.authorize', {
            account_list: [{ loginid: 'CR123', currency: 'USD', balance: 100, is_virtual: 0 }],
            current_account: {
                loginid: 'CR123',
                currency: 'USD',
                is_virtual: 0,
                balance: 123.45,
            },
        });

        expect(client.balance).toBe('123.45');
        expect(client.balance_loginid).toBe('CR123');
        expect(client.currency).toBe('USD');
        expect(client.loginid).toBe('CR123');
    });
});
