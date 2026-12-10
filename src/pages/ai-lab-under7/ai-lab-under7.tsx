import { useEffect, useRef, useState } from 'react';
import {
    account_list$,
    authData$,
    connectionStatus$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import {
    UNDER7_DEFAULT_MARKET,
    Under7FeedDiagnostics,
    Under7ShadowScannerState,
} from '../../ai-lab/under7/under7-types';
import { Under7Feed } from '../../ai-lab/under7/under7-feed';
import { Under7Panel } from '../../ai-lab/under7/under7-panel';
import { Under7FreshnessEvidenceImport } from '../../ai-lab/under7/under7-freshness-evidence-import';
import { evaluateUnder7DemoAccount } from '../../ai-lab/under7/under7-account-guard';
import {
    under7DemoAccountVerification,
    Under7DemoVerificationResult,
} from '../../ai-lab/under7/under7-demo-account-verification';

let previousFeedDisposal: Promise<void> = Promise.resolve();

const AiLabUnder7 = () => {
    const [state, setState] =
        useState<Under7ShadowScannerState | null>(null);
    const [feedDiagnostics, setFeedDiagnostics] =
        useState<Under7FeedDiagnostics | null>(null);
    const [accountGuard, setAccountGuard] = useState(() => ({
        allowed: false,
        reason: 'FRESH_DIRECT_DEMO_VERIFICATION_REQUIRED',
    }));
    const [verificationPending, setVerificationPending] = useState(false);
    const [connectionStatus, setConnectionStatus] = useState(
        connectionStatus$.getValue(),
    );
    const activationRequested = useRef(false);

    const evaluateGuard = (
        result: Under7DemoVerificationResult | null,
    ) =>
        evaluateUnder7DemoAccount({
            authorized: isAuthorized$.getValue(),
            selectedLoginid: localStorage.getItem('active_loginid'),
            authData: authData$.getValue(),
            freshVerificationStatus: result?.status ?? null,
            freshVerificationExpiresAt: result?.expiresAt ?? null,
        });

    const applyVerificationResult = (result: Under7DemoVerificationResult | null) => {
        setAccountGuard(evaluateGuard(result));
    };

    const connectDerivDemo = async () => {
        activationRequested.current = true;
        setVerificationPending(true);
        try {
            const result = await under7DemoAccountVerification.verify();
            if (result.status !== 'VERIFIED_DEMO') {
                activationRequested.current = false;
            }
        } finally {
            setVerificationPending(false);
        }
    };

    useEffect(() => {
        let feed: Under7Feed | null = null;
        let feedStarting = false;
        let scannerUnsubscribe: (() => void) | null = null;
        let diagnosticsUnsubscribe: (() => void) | null = null;
        let mounted = true;

        const startFeed = () => {
            if (feed || feedStarting) return;

            if (!evaluateGuard(under7DemoAccountVerification.getFreshResult()).allowed) return;

            feedStarting = true;
            void previousFeedDisposal
                .then(() => {
                    if (!mounted || feed) return;
                    if (
                        !evaluateGuard(
                            under7DemoAccountVerification.getFreshResult(),
                        ).allowed
                    ) {
                        return;
                    }

                    feed = new Under7Feed({
                        focusMarket: UNDER7_DEFAULT_MARKET,
                        // No approved W4 timeout is configured for this page; stay stale.
                        freshnessTimeoutMs: {},
                        isVerificationValid: () =>
                            evaluateGuard(
                                under7DemoAccountVerification.getFreshResult(),
                            ).allowed,
                        onError: (message, market) => {
                            console.error(
                                `[Under7Feed]${market ? ` ${market}:` : ''} ${message}`,
                            );
                        },
                    });

                    scannerUnsubscribe = feed.subscribeScanner(setState);
                    diagnosticsUnsubscribe =
                        feed.subscribeDiagnostics(setFeedDiagnostics);

                    setState(feed.getScannerState());
                    setFeedDiagnostics(feed.getDiagnostics());
                    void feed.start();
                })
                .finally(() => {
                    feedStarting = false;
                });
        };

        const stopFeed = () => {
            scannerUnsubscribe?.();
            diagnosticsUnsubscribe?.();
            scannerUnsubscribe = null;
            diagnosticsUnsubscribe = null;
            if (feed) {
                // dispose() stops the feed synchronously, then releases the
                // record store; call stop() only through its owner.
                const disposing = feed.dispose();
                feed = null;
                // Serialize the next start behind this cleanup so an old
                // mount's persistence cleanup cannot overlap a remount.
                previousFeedDisposal = disposing.catch(() => undefined);
            }
            setState(null);
            setFeedDiagnostics(null);
        };

        const evaluate = () => {
            if (!mounted) return;
            setConnectionStatus(connectionStatus$.getValue());
            const nextResult = under7DemoAccountVerification.getFreshResult();
            applyVerificationResult(nextResult);

            if (!activationRequested.current || !evaluateGuard(nextResult).allowed) {
                stopFeed();
                return;
            }

            startFeed();
        };

        evaluate();
        const subscriptions = [
            authData$.subscribe(evaluate),
            account_list$.subscribe(evaluate),
            isAuthorized$.subscribe(evaluate),
            connectionStatus$.subscribe(evaluate),
        ];
        const verificationUnsubscribe =
            under7DemoAccountVerification.subscribe(result => {
                const freshResult =
                    under7DemoAccountVerification.getFreshResult() ?? result;
                applyVerificationResult(freshResult);
                if (
                    activationRequested.current &&
                    evaluateGuard(freshResult).allowed
                ) {
                    startFeed();
                } else {
                    stopFeed();
                }
            });
        window.addEventListener('storage', evaluate);

        return () => {
            mounted = false;
            activationRequested.current = false;
            verificationUnsubscribe();
            under7DemoAccountVerification.resetForPageUnmount();
            subscriptions.forEach(subscription => subscription.unsubscribe());
            window.removeEventListener('storage', evaluate);
            stopFeed();
        };
    }, []);

    return (
        <div className='ai-lab-under7'>
            <header className='ai-lab-under7__header'>
                <div>
                    <h1>Under 7 Shadow Lab</h1>
                    <p>
                        Observation-only pipeline for the
                        Under 7 hypothesis. It does not place
                        orders, reserve signals or start bots.
                    </p>
                </div>
                <span className='ai-lab-under7__badge'>
                    SHADOW MODE
                </span>
            </header>

            <section aria-label='Demo connection'>
                <p>Online observation requires an explicit Demo-only connection.</p>
                <dl>
                    <dt>Deriv connection</dt>
                    <dd>{connectionStatus}</dd>
                    <dt>Under7 feed</dt>
                    <dd>{feedDiagnostics ? 'running' : 'stopped'}</dd>
                    <dt>Feed generation</dt>
                    <dd>{feedDiagnostics?.metadataGeneration ?? 'not started'}</dd>
                </dl>
                <button
                    type='button'
                    onClick={() => void connectDerivDemo()}
                    disabled={verificationPending || accountGuard.allowed}
                >
                    {verificationPending ? 'Verifying Demo account…' : 'Connect Deriv Demo'}
                </button>
                <p role='status'>
                    {accountGuard.allowed
                        ? 'Verified Demo observation active.'
                        : accountGuard.reason}
                </p>
            </section>

            <Under7FreshnessEvidenceImport />
            <Under7Panel
                state={state}
                feedDiagnostics={feedDiagnostics}
                accountGuard={accountGuard}
            />
        </div>
    );
};

export default AiLabUnder7;
