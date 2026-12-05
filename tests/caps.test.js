import { afterEach, describe, expect, it, vi } from 'vitest';
import { enterFullscreen, getPads, hasWebRTC, lockLandscape, rumble, vibrate, wakeLock } from '../src/platform/caps.js';

afterEach(() => vi.unstubAllGlobals());

const boom = () => {
    throw new Error('NotAllowedError');
};
const reject = () => Promise.reject(new Error('NotAllowedError'));

describe('safe capability wrappers', () => {
    it('vibrate: missing, throwing and working', () => {
        vi.stubGlobal('navigator', {});
        expect(vibrate(10)).toBe(false);
        vi.stubGlobal('navigator', { vibrate: boom });
        expect(vibrate(10)).toBe(false);
        vi.stubGlobal('navigator', { vibrate: () => true });
        expect(vibrate(10)).toBe(true);
    });

    it('getPads: missing API, throwing API, null slots', () => {
        vi.stubGlobal('navigator', {});
        expect(getPads()).toEqual([]);
        vi.stubGlobal('navigator', { getGamepads: boom });
        expect(getPads()).toEqual([]);
        vi.stubGlobal('navigator', { getGamepads: () => [null, { id: 'a' }, null] });
        expect(getPads()).toEqual([{ id: 'a' }]);
    });

    it('rumble: no actuator, throwing and rejecting actuators resolve false', async () => {
        expect(await rumble(null)).toBe(false);
        expect(await rumble({})).toBe(false);
        expect(await rumble({ vibrationActuator: { playEffect: boom } })).toBe(false);
        expect(await rumble({ vibrationActuator: { playEffect: reject } })).toBe(false);
        const playEffect = vi.fn(() => Promise.resolve('complete'));
        expect(await rumble({ vibrationActuator: { playEffect } }, { strong: 1, ms: 50 })).toBe(true);
        expect(playEffect).toHaveBeenCalledWith('dual-rumble', expect.objectContaining({ duration: 50 }));
    });

    it('wakeLock: unsupported, rejecting and working; release is always safe', async () => {
        vi.stubGlobal('navigator', {});
        expect(await wakeLock.acquire()).toBe(false);
        expect(await wakeLock.release()).toBe(false);
        vi.stubGlobal('navigator', { wakeLock: { request: reject } });
        expect(await wakeLock.acquire()).toBe(false);
        const sentinel = { release: vi.fn(() => Promise.resolve()), addEventListener: vi.fn() };
        vi.stubGlobal('navigator', { wakeLock: { request: () => Promise.resolve(sentinel) } });
        expect(await wakeLock.acquire()).toBe(true);
        expect(await wakeLock.release()).toBe(true);
        expect(sentinel.release).toHaveBeenCalled();
    });

    it('enterFullscreen: no document, disabled, rejecting, working', async () => {
        vi.stubGlobal('document', undefined);
        expect(await enterFullscreen()).toBe(false);
        vi.stubGlobal('document', { fullscreenEnabled: false, documentElement: {} });
        expect(await enterFullscreen()).toBe(false);
        vi.stubGlobal('document', { fullscreenEnabled: true, documentElement: { requestFullscreen: reject } });
        expect(await enterFullscreen()).toBe(false);
        vi.stubGlobal('document', {
            fullscreenEnabled: true,
            documentElement: { requestFullscreen: () => Promise.resolve() }
        });
        expect(await enterFullscreen()).toBe(true);
    });

    it('lockLandscape: iOS (no lock), rejecting, working', async () => {
        vi.stubGlobal('screen', {});
        expect(await lockLandscape()).toBe(false);
        vi.stubGlobal('screen', { orientation: { lock: reject } });
        expect(await lockLandscape()).toBe(false);
        vi.stubGlobal('screen', { orientation: { lock: () => Promise.resolve() } });
        expect(await lockLandscape()).toBe(true);
    });

    it('hasWebRTC', () => {
        expect(hasWebRTC()).toBe(false);
        vi.stubGlobal('RTCPeerConnection', function RTCPeerConnection() {});
        expect(hasWebRTC()).toBe(true);
    });
});
