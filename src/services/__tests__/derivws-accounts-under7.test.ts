import { DerivWSAccountsService } from '../derivws-accounts.service';

jest.mock('@/components/shared', () => ({
    isProduction: () => false,
}));

const response = (body: unknown, ok = true) =>
    Promise.resolve({
        ok,
        status: ok ? 200 : 500,
        json: () => Promise.resolve(body),
    } as Response);

describe('DerivWSAccountsService.fetchFreshAccountsForUnder7', () => {
    beforeEach(() => {
        jest.restoreAllMocks();
        global.fetch = jest.fn();
    });

    it('uses a fresh request without touching the normal cache or session storage', async () => {
        const fetchMock = global.fetch as jest.Mock;
        fetchMock.mockReturnValue(response({ data: [{
                account_id: 'VRTC123',
                balance: '1',
                currency: 'USD',
                group: 'demo',
                status: 'active',
                account_type: 'demo',
                is_virtual: 1,
            }] }));
        const storeSpy = jest.spyOn(DerivWSAccountsService, 'storeAccounts');

        await DerivWSAccountsService.fetchFreshAccountsForUnder7('secret-token');

        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining('/accounts'),
            expect.objectContaining({
                method: 'GET',
                headers: { Authorization: 'Bearer secret-token' },
            }),
        );
        expect(storeSpy).not.toHaveBeenCalled();
        expect(sessionStorage.getItem('deriv_accounts')).toBeNull();
    });

    it.each([
        null,
        {},
        { data: [{ account_id: 'VRTC123' }] },
        { data: [{
            account_id: 'VRTC123',
            balance: '1',
            currency: 'USD',
            group: 'demo',
            status: 'active',
            account_type: 'demo',
        }] },
        { data: [{
            account_id: 'VRTC123',
            balance: '1',
            currency: 'USD',
            group: 'demo',
            status: 'active',
                account_type: 'unknown',
                is_virtual: 1,
        }] },
    ])('rejects malformed direct response %#', async body => {
        (global.fetch as jest.Mock).mockReturnValue(response(body));

        await expect(
            DerivWSAccountsService.fetchFreshAccountsForUnder7('secret-token'),
        ).rejects.toThrow('malformed');
    });

    it('does not expose response or token details in a request failure', async () => {
        (global.fetch as jest.Mock).mockReturnValue(response({}, false));

        await expect(
            DerivWSAccountsService.fetchFreshAccountsForUnder7('secret-token'),
        ).rejects.toThrow('500');
    });
});
