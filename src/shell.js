import { audio } from './audio.js';
import { buzz, rumblePulse } from './haptics.js';
import {
    hideRadio,
    onDistrict,
    onHpLoss,
    showBigBanner,
    showBreath,
    showPager,
    showRadio,
    showShopPrompt,
    updateClock,
    updateHUD,
    updateMissionClock,
    updatePtsDrawer
} from './hud.js';
import { drain } from './sim/events.js';
import { bark, closeDialogue, openDialogueFromSim } from './dialogue/index.js';
import { persistIfDirty } from './dialogue/persist.js';

// The shell end of the sim event bus: replays queued sim events into the existing audio / HUD / DOM handlers.
function handle(name, a) {
    switch (name) {
        case 'pager':
            return showPager(a[0]);
        case 'banner':
            return showBigBanner(a[0], a[1], a[2], a[3]);
        case 'radioShow':
            return showRadio(a[0]);
        case 'radioHide':
            return hideRadio();
        case 'hudDirty':
            updateHUD();
            return persistIfDirty(); // story flags / completed missions survive a reload
        case 'dialogue':
            return openDialogueFromSim(a[0]);
        case 'dialogueClose':
            return closeDialogue();
        case 'bark':
            return bark(a[0], a[1], a[2]);
        case 'caption':
        case 'captionHide':
            return; // the letterbox caption view lands with the shell commit
        case 'buzz':
            return buzz(a[0]);
        case 'breath':
            return showBreath(a[0] < 0 ? null : a[0]);
        case 'wantedCooling':
            return document.getElementById('hud-wanted')?.classList.toggle('cooling', a[0]);
        case 'hpLoss':
            rumblePulse(0.3 + a[0] / 40, 160);
            return onHpLoss(a[0]);
        case 'district':
            return onDistrict(a[0]);
        case 'shopPrompt':
            return showShopPrompt(a[0]);
        default:
            return audio[name](...a); // every remaining op is an audio.* one-shot of the same name
    }
}

export const drainToShell = () => {
    updateClock(); // 24h time / weather / LIGHTS OFF, DOM writes only on change
    updateMissionClock(); // job countdown, one DOM write per whole second
    updatePtsDrawer(); // tuck the PTS drawer 3.5 s after the last score event (runs every frame)
    drain(handle);
};
