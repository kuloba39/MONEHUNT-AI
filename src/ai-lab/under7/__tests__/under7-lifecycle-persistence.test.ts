import { Under7ShadowScanner } from '../under7-scanner';

describe('Under7 lifecycle persistence failure boundary', () => {
    it('keeps generation invalidation pending and rejects evidence when IndexedDB is unavailable', async () => {
        expect(typeof indexedDB).toBe('undefined');

        const scanner = new Under7ShadowScanner();

        const reset = await scanner.resetForGeneration();
        expect(reset.durable).toBe(false);

        const result = scanner.feedTick({
            market: '1HZ75V',
            quote: '100.27',
            epoch: 1,
            pipSize: 2,
        });
        expect(result.accepted).toBeNull();
        expect(result.rejected?.reason).toBe(
            'GENERATION_INVALIDATION_PENDING',
        );
        expect(scanner.getLifecycleAuditDiagnostics().status).toBe(
            'DEGRADED',
        );

        const retry = await scanner.retryLifecycleAudit();
        expect(retry.durable).toBe(false);

        const history = await scanner.getLifecycleHistory();
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({
            kind: 'GENERATION_INVALIDATED',
            persistence: 'FAILED',
            sequence: null,
        });
        await scanner.closeLifecycleAudit();
    });
});
