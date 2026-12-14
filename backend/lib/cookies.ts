import type { Request, Response } from 'express';

export const ACCESS_COOKIE = 'ss_access';
export const REFRESH_COOKIE = 'ss_refresh';

const ACCESS_MAX_AGE_SECONDS = 2 * 60 * 60;
const REFRESH_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;

type SameSite = 'Lax' | 'Strict' | 'None';

function sameSite(): SameSite {
    const configured = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
    if (configured === 'strict') return 'Strict';
    if (configured === 'none') return 'None';
    return 'Lax';
}

function useSecureCookies(): boolean {
    // Browsers reject SameSite=None without Secure, so force it in that mode.
    if (sameSite() === 'None') return true;

    const configured = (process.env.COOKIE_SECURE || '').toLowerCase();
    if (configured === 'true') return true;
    if (configured === 'false') return false;
    return process.env.NODE_ENV === 'production';
}

function cookieAttributes(maxAgeSeconds: number): string {
    const parts = [
        'Path=/',
        'HttpOnly',
        `Max-Age=${maxAgeSeconds}`,
        `SameSite=${sameSite()}`
    ];

    if (useSecureCookies()) parts.push('Secure');

    const domain = process.env.COOKIE_DOMAIN?.trim();
    if (domain) parts.push(`Domain=${domain}`);

    return parts.join('; ');
}

function serialize(name: string, value: string, maxAgeSeconds: number): string {
    return `${name}=${encodeURIComponent(value)}; ${cookieAttributes(maxAgeSeconds)}`;
}

export function parseCookies(header: string | undefined): Record<string, string> {
    const cookies: Record<string, string> = {};
    if (!header) return cookies;

    for (const part of header.split(';')) {
        const separator = part.indexOf('=');
        if (separator < 1) continue;

        const name = part.slice(0, separator).trim();
        if (!name) continue;

        const rawValue = part.slice(separator + 1).trim();
        try {
            cookies[name] = decodeURIComponent(rawValue);
        } catch {
            cookies[name] = rawValue;
        }
    }

    return cookies;
}

export function getCookieToken(req: Request, name: string): string | undefined {
    return parseCookies(req.headers.cookie)[name];
}

export function setAuthCookies(res: Response, accessToken: string, refreshToken: string): void {
    res.append('Set-Cookie', serialize(ACCESS_COOKIE, accessToken, ACCESS_MAX_AGE_SECONDS));
    res.append('Set-Cookie', serialize(REFRESH_COOKIE, refreshToken, REFRESH_MAX_AGE_SECONDS));
}

export function clearAuthCookies(res: Response): void {
    const expired = 'Expires=Thu, 01 Jan 1970 00:00:00 GMT';
    res.append('Set-Cookie', `${ACCESS_COOKIE}=; ${cookieAttributes(0)}; ${expired}`);
    res.append('Set-Cookie', `${REFRESH_COOKIE}=; ${cookieAttributes(0)}; ${expired}`);
}

export function isCrossSiteCookieMode(): boolean {
    return sameSite() === 'None';
}
