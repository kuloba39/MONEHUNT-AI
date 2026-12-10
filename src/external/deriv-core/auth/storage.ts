import type { AuthInfo, DerivAccount, StoredCSRFToken, StoredCodeVerifier } from '../types';
import { removeCookies } from '@/components/shared/utils/storage/storage';
import { publishUnder7AuthorizationEvent } from '../../../services/under7-authorization-events';

const CSRF_TOKEN_KEY = 'oauth_csrf_token';
const CODE_VERIFIER_KEY = 'oauth_code_verifier';
const AUTH_INFO_KEY = 'auth_info';
const DERIV_ACCOUNTS_KEY = 'deriv_accounts';
const ACTIVE_LOGINID_KEY = 'active_loginid';
const ACCOUNT_TYPE_KEY = 'account_type';
const SESSION_TOKEN_KEY = 'session_token';
const CLIENT_INFORMATION_COOKIE_KEY = 'client_information';

/*
 * Legacy MONEHUNT auth/account keys are still read by account switching,
 * account-list presentation and the vendored bot API. They belong to the same
 * cleanup boundary as the canonical OAuth data.
 */
const LEGACY_AUTH_TOKEN_KEY = 'authToken';
const LEGACY_ACCOUNTS_LIST_KEY = 'accountsList';
const LEGACY_CLIENT_ACCOUNTS_KEY = 'clientAccounts';
const LEGACY_CLIENT_COUNTRY_KEY = 'client.country';
const LEGACY_CLIENT_ACCOUNT_DETAILS_KEY = 'client_account_details';
const LEGACY_CALLBACK_TOKEN_KEY = 'callback_token';

const TOKEN_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes

// --- CSRF Token ---

export function storeCSRFToken(token: string): void {
  const stored: StoredCSRFToken = { value: token, createdAt: Date.now() };
  sessionStorage.setItem(CSRF_TOKEN_KEY, JSON.stringify(stored));
}

export function getCSRFToken(): string | null {
  const raw = sessionStorage.getItem(CSRF_TOKEN_KEY);
  if (!raw) return null;

  const stored: StoredCSRFToken = JSON.parse(raw);
  if (Date.now() - stored.createdAt > TOKEN_MAX_AGE_MS) {
    clearCSRFToken();
    return null;
  }
  return stored.value;
}

export function clearCSRFToken(): void {
  sessionStorage.removeItem(CSRF_TOKEN_KEY);
}

// --- PKCE Code Verifier ---

export function storeCodeVerifier(verifier: string): void {
  const stored: StoredCodeVerifier = { value: verifier, createdAt: Date.now() };
  sessionStorage.setItem(CODE_VERIFIER_KEY, JSON.stringify(stored));
}

export function getCodeVerifier(): string | null {
  const raw = sessionStorage.getItem(CODE_VERIFIER_KEY);
  if (!raw) return null;

  const stored: StoredCodeVerifier = JSON.parse(raw);
  if (Date.now() - stored.createdAt > TOKEN_MAX_AGE_MS) {
    clearCodeVerifier();
    return null;
  }
  return stored.value;
}

export function clearCodeVerifier(): void {
  sessionStorage.removeItem(CODE_VERIFIER_KEY);
}

// --- Auth Info ---

export function storeAuthInfo(authInfo: AuthInfo): void {
  publishUnder7AuthorizationEvent('AUTH_SESSION_REPLACED');
  localStorage.setItem(AUTH_INFO_KEY, JSON.stringify(authInfo));
}

export function getAuthInfo(): AuthInfo | null {
  const raw = localStorage.getItem(AUTH_INFO_KEY);
  if (!raw) return null;

  const authInfo: AuthInfo = JSON.parse(raw);
  if (authInfo.expires_at && Date.now() > authInfo.expires_at * 1000) {
    return null; // Token expired
  }
  return authInfo;
}

export function clearAuthInfo(): void {
  publishUnder7AuthorizationEvent('AUTH_SESSION_CLEARED');
  localStorage.removeItem(AUTH_INFO_KEY);
}

// --- Deriv Accounts ---

export function storeDerivAccounts(accounts: DerivAccount[]): void {
  publishUnder7AuthorizationEvent('ACCOUNT_LIST_REPLACED');
  localStorage.setItem(DERIV_ACCOUNTS_KEY, JSON.stringify(accounts));
}

export function getDerivAccounts(): DerivAccount[] | null {
  const raw = localStorage.getItem(DERIV_ACCOUNTS_KEY);
  if (!raw) return null;
  return JSON.parse(raw);
}

export function clearDerivAccounts(): void {
  publishUnder7AuthorizationEvent('ACCOUNT_LIST_REPLACED');
  localStorage.removeItem(DERIV_ACCOUNTS_KEY);
}

// --- Active Login ID (localStorage) ---

export function setActiveLoginId(loginId: string): void {
  if (localStorage.getItem(ACTIVE_LOGINID_KEY) !== loginId) {
    publishUnder7AuthorizationEvent('SELECTED_ACCOUNT_CHANGED');
  }
  localStorage.setItem(ACTIVE_LOGINID_KEY, loginId);
}

export function getActiveLoginId(): string | null {
  return localStorage.getItem(ACTIVE_LOGINID_KEY);
}

// --- Account Type (localStorage) ---

export function setAccountType(type: 'demo' | 'real'): void {
  if (localStorage.getItem(ACCOUNT_TYPE_KEY) !== type) {
    publishUnder7AuthorizationEvent('ACCOUNT_TYPE_CHANGED');
  }
  localStorage.setItem(ACCOUNT_TYPE_KEY, type);
}

export function clearAccountType(): void {
  if (localStorage.getItem(ACCOUNT_TYPE_KEY) !== null) {
    publishUnder7AuthorizationEvent('ACCOUNT_TYPE_CHANGED');
  }
  localStorage.removeItem(ACCOUNT_TYPE_KEY);
}

export function getAccountType(): string | null {
  return localStorage.getItem(ACCOUNT_TYPE_KEY);
}

// --- Clear All Auth Data ---

/**
 * Canonical auth/cache cleanup boundary.
 *
 * clearAuthInfo() publishes AUTH_SESSION_CLEARED before auth_info is removed.
 * This helper owns the canonical account cache in both storages, the legacy
 * session/account keys, selected-account identity, derived account type and the
 * account-metadata cookie. Callers must not maintain a second list of auth
 * keys to remove.
 */
export function clearAllAuthData(): void {
  clearCSRFToken();
  clearCodeVerifier();
  clearAuthInfo();
  clearDerivAccounts();
  sessionStorage.removeItem(DERIV_ACCOUNTS_KEY);
  localStorage.removeItem(SESSION_TOKEN_KEY);
  removeCookies(CLIENT_INFORMATION_COOKIE_KEY);
  if (localStorage.getItem(ACTIVE_LOGINID_KEY) !== null) {
    publishUnder7AuthorizationEvent('SELECTED_ACCOUNT_CHANGED');
  }
  localStorage.removeItem(ACTIVE_LOGINID_KEY);
  localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
  localStorage.removeItem(LEGACY_ACCOUNTS_LIST_KEY);
  localStorage.removeItem(LEGACY_CLIENT_ACCOUNTS_KEY);
  localStorage.removeItem(LEGACY_CLIENT_COUNTRY_KEY);
  localStorage.removeItem(LEGACY_CLIENT_ACCOUNT_DETAILS_KEY);
  localStorage.removeItem(LEGACY_CALLBACK_TOKEN_KEY);
  clearAccountType();
}
