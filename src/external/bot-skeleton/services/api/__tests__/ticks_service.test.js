import TicksService from '../ticks_service';
import { api_base } from '../api-base';

jest.mock('../api-base', () => ({
    api_base: {
        api: null,
        pip_sizes: {},
        pushSubscription: jest.fn(),
    },
}));

describe('TicksService subscription ownership', () => {
    let mockApi;

    beforeEach(() => {
        jest.clearAllMocks();
        mockApi = {
            send: jest.fn(),
            forget: jest.fn().mockResolvedValue({}),
            onMessage: jest.fn(() => ({ subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })) })),
        };
        api_base.api = mockApi;
    });

    afterEach(() => {
        api_base.api = null;
    });

    it('forgets only the subscription IDs owned by this service instance', async () => {
        const botService = new TicksService();
        const sameSymbolService = new TicksService();
        const differentSymbolService = new TicksService();
        botService.pipSizes = {};
        sameSymbolService.pipSizes = {};
        differentSymbolService.pipSizes = {};
        mockApi.send
            .mockResolvedValueOnce({
                subscription: { id: 'bot-ticks' },
                history: { times: [1], prices: [100] },
            })
            .mockResolvedValueOnce({
                subscription: { id: 'same-symbol-ticks' },
                history: { times: [2], prices: [101] },
            })
            .mockResolvedValueOnce({
                subscription: { id: 'different-symbol-ticks' },
                history: { times: [2], prices: [101] },
            });

        await botService.requestTicks({ symbol: 'R_100', style: 'ticks' });
        await sameSymbolService.requestTicks({ symbol: 'R_100', style: 'ticks' });
        await differentSymbolService.requestTicks({ symbol: 'R_50', style: 'ticks' });
        await botService.forget();

        expect(mockApi.forget).toHaveBeenCalledTimes(1);
        expect(mockApi.forget).toHaveBeenCalledWith('bot-ticks');
        expect(mockApi.forgetAll).toBeUndefined();
    });

    it('forgets a subscription whose response arrives after owner cleanup', async () => {
        const service = new TicksService();
        service.pipSizes = {};
        let resolveSubscription;
        mockApi.send.mockReturnValue(
            new Promise(resolve => {
                resolveSubscription = resolve;
            })
        );

        const request = service.requestTicks({ symbol: 'R_100', style: 'ticks' });
        await service.unsubscribeFromTicksService();
        resolveSubscription({
            subscription: { id: 'late-ticks' },
            history: { times: [1], prices: [100] },
        });
        await request;

        expect(mockApi.forget).toHaveBeenCalledWith('late-ticks');
    });
});
