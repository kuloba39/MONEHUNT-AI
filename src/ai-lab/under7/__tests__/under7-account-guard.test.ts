import { evaluateUnder7DemoAccount } from '../under7-account-guard';

const now = 1_800_000_000;

const input = {
    authorized: true,
    selectedLoginid: 'VRTC123',
    authData: {
        loginid: 'VRTC123',
        balance: 1000,
        currency: 'USD',
        is_virtual: 1 as const,
    },
    freshVerificationStatus: 'VERIFIED_DEMO' as const,
    freshVerificationExpiresAt: now + 60,
    nowSeconds: now,
};

describe('evaluateUnder7DemoAccount', () => {
    it('allows only a fresh verified demo identity that matches the selected account', () => {
        expect(evaluateUnder7DemoAccount(input)).toEqual({
            allowed: true,
            reason: 'FRESH_DIRECT_DEMO_ACCOUNT_VERIFIED',
        });
    });

    it.each([
        ['missing verification', { freshVerificationStatus: null }],
        ['stale verification', { freshVerificationStatus: 'STALE_RESPONSE' as const }],
        ['real account', { freshVerificationStatus: 'REAL_ACCOUNT' as const }],
        ['unverified account', { authorized: false }],
        ['missing selected account', { selectedLoginid: null }],
        ['missing authenticated identity', { authData: null }],
        ['identity conflict', { authData: { ...input.authData, loginid: 'VRTC999' } }],
        ['missing expiry', { freshVerificationExpiresAt: null }],
        ['expired expiry', { freshVerificationExpiresAt: now }],
        ['non-integer expiry', { freshVerificationExpiresAt: now + 0.5 }],
    ])('blocks %s', (_label, override) => {
        expect(
            evaluateUnder7DemoAccount({
                ...input,
                ...override,
            }).allowed,
        ).toBe(false);
    });

    it('never treats account_type as demo proof', () => {
        expect(
            evaluateUnder7DemoAccount({
                ...input,
                freshVerificationStatus: 'REAL_ACCOUNT',
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'FRESH_DIRECT_DEMO_VERIFICATION_REQUIRED',
        });
    });
});
